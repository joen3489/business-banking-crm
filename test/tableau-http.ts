import type { AddressInfo } from 'node:net';
import type { EnrichmentRuntime } from '../src/enrichment/config.ts';
import { createApp } from '../src/http/app.ts';
import { DEMO_USERS } from '../src/demo/seed-data.ts';
import { DEMO_TABLEAU_CONFIG } from '../src/demo/tableau.ts';
import type { TableauConfig } from '../src/tableau/client.ts';
import { fetchWith } from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';

export type Browser = { cookie: string; csrf: string };

/** The demo app on a free port, over the same database as `demo`, with the demo Tableau behind it. */
export async function startApp(
  demo: Demo,
  override: Record<string, string> = {},
  tableau: { config: TableauConfig; fetch: typeof fetch } = {
    config: DEMO_TABLEAU_CONFIG,
    fetch: fetchWith(override),
  },
  enrichment?: EnrichmentRuntime,
) {
  const server = createApp(demo.db, 'demo', { tableau, enrichment });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function signIn(key: string): Promise<Browser> {
    const email = DEMO_USERS.find((user) => user.key === key)?.email ?? '';
    const row = demo.db.prepare('SELECT id FROM users WHERE email = ?').get(email) as {
      id: string;
    };
    const response = await fetch(`${base}/sign-in/demo`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ user: row.id }).toString(),
    });
    const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const session = demo.db
      .prepare('SELECT csrf_token FROM sessions WHERE user_id = ?')
      .get(row.id) as { csrf_token: string };
    return { cookie, csrf: session.csrf_token };
  }

  const get = (browser: Browser, path: string) =>
    fetch(`${base}${path}`, { redirect: 'manual', headers: { cookie: browser.cookie } });

  /** A field given as a list is sent once for each value, like a group of checkboxes. */
  const post = (browser: Browser, path: string, fields: Record<string, string | string[]> = {}) => {
    const body = new URLSearchParams({ _csrf: browser.csrf });
    for (const [name, value] of Object.entries(fields)) {
      [value].flat().forEach((item) => body.append(name, item));
    }
    return fetch(`${base}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        cookie: browser.cookie,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
  };

  return { signIn, get, post, close: () => server.close() };
}

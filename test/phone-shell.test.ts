import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from '../src/http/app.ts';
import { html, layout } from '../src/http/html.ts';
import { table } from '../src/http/pages/widgets.ts';
import { sidebar } from '../src/http/nav.ts';
import { listCard } from '../src/http/pages/layout-widgets.ts';
import { applyTheme } from '../src/http/theme.ts';
import { freshDatabase } from './helpers.ts';

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

function get(base: string, path: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    http
      .get(`${base}${path}`, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      })
      .on('error', reject);
  });
}

/** A signed-out client: demo mode asks everyone to sign in first. */
async function signedOut<Result>(action: (base: string) => Promise<Result>): Promise<Result> {
  const server = createApp(freshDatabase(), 'demo');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await action(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

test('the manifest is public JSON for a standalone app', async () => {
  await signedOut(async (base) => {
    const reply = await get(base, '/manifest.webmanifest');
    assert.equal(reply.status, 200);
    assert.match(String(reply.headers['content-type']), /^application\/manifest\+json/);
    assert.match(String(reply.headers['cache-control']), /max-age=3600/);
    const manifest = JSON.parse(reply.body.toString());
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    const sizes = manifest.icons.map((entry: { sizes: string }) => entry.sizes);
    assert.deepEqual(sizes, ['192x192', '512x512', '512x512']);
  });
});

test('the touch icon and the manifest icons are public PNGs', async () => {
  await signedOut(async (base) => {
    for (const path of [
      '/apple-touch-icon.png',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/icons/icon-maskable-512.png',
    ]) {
      const reply = await get(base, path);
      assert.equal(reply.status, 200, path);
      assert.equal(reply.headers['content-type'], 'image/png');
      assert.match(String(reply.headers['cache-control']), /max-age=86400/);
      assert.equal(reply.body.subarray(1, 4).toString(), 'PNG');
    }
    assert.equal((await get(base, '/icons/secret.png')).status, 404);
    assert.notEqual((await get(base, '/icons/..%2Fserver.ts')).status, 200);
  });
});

test('the layout carries the viewport, theme and Home Screen tags', () => {
  const page = layout('Probe', html`<p>Hello</p>`).value;
  assert.match(page, /viewport-fit=cover/);
  assert.doesNotMatch(page, /user-scalable|maximum-scale/);
  assert.match(page, /name="theme-color"[^>]*prefers-color-scheme: light/);
  assert.match(page, /name="theme-color"[^>]*prefers-color-scheme: dark/);
  assert.match(page, /name="apple-mobile-web-app-capable" content="yes"/);
  assert.match(page, /name="apple-mobile-web-app-title" content="CRM"/);
  assert.match(page, /rel="manifest" href="\/manifest.webmanifest"/);
  assert.match(page, /rel="apple-touch-icon" href="\/apple-touch-icon.png"/);
});

test('the bottom tab bar is a labelled landmark that marks the current tab', () => {
  const session = {
    actor: { id: 'u', name: 'Pat', role: 'banker' },
    csrfToken: 't',
    tokenHash: null,
  } as unknown as Parameters<typeof sidebar>[0];
  const bar = sidebar(session, '/deals/abc', null).value;
  assert.match(bar, /<nav class="tabbar" aria-label="Quick">/);
  assert.match(bar, /<a href="\/deals"\s+aria-current="page"/);
  assert.doesNotMatch(bar, /<a href="\/contacts"\s+aria-current/);
  for (const label of ['Today', 'Deals', 'Contacts', 'New', 'More']) {
    assert.ok(bar.includes(`<span>${label}</span>`), label);
  }
});

test('the bottom bar "+" opens the New menu with the business card first; analysts get Tasks', () => {
  const session = (role: string) =>
    ({
      actor: { id: 'u', name: 'Pat', role },
      csrfToken: 't',
      tokenHash: null,
    }) as unknown as Parameters<typeof sidebar>[0];
  const bar = sidebar(session('banker'), '/', null).value.split('<nav class="tabbar"')[1] ?? '';
  assert.match(bar, /<details class="tab-new">\s*<summary>/);
  const items =
    [...bar.matchAll(/<div class="tab-new-items"[^>]*>([\s\S]*?)<\/div>/g)][0]?.[1] ?? '';
  const hrefs = [...items.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(hrefs[0], '/cards/new');
  assert.ok(hrefs.includes('/deals/new') && hrefs.includes('/tasks/new'));
  const analyst = sidebar(session('analyst'), '/tasks', null).value.split('<nav class="tabbar"')[1];
  assert.doesNotMatch(analyst ?? '', /tab-new/);
  assert.match(analyst ?? '', /<a href="\/tasks"\s+aria-current="page"/);
});

test('table cells carry their escaped column heading for the phone card layout', () => {
  const rows = [
    html`<tr>
      <td>Acme</td>
      <td>$5</td>
      <td></td>
    </tr>`,
  ];
  const out = table(['Deal', 'Amount "x"', ''], rows, 'None').value;
  assert.match(out, /<td data-label="Deal">Acme/);
  assert.match(out, /<td data-label="Amount &quot;x&quot;">\$5/);
  assert.match(out, /<td><\/td>/);
});

test('a chosen theme keeps one theme-color tag; System keeps both', () => {
  const page = layout('Page', html`<p>Hello</p>`).value;
  assert.equal(applyTheme(page, 'system'), page);
  const dark = applyTheme(page, 'dark');
  assert.equal(dark.match(/name="theme-color"/g)?.length, 1);
  assert.match(dark, /name="theme-color" content="#141d2f" \/>/);
  const light = applyTheme(page, 'light');
  assert.equal(light.match(/name="theme-color"/g)?.length, 1);
  assert.match(light, /name="theme-color" content="#ffffff" \/>/);
  assert.doesNotMatch(light, /prefers-color-scheme/);
});

test('a list card folds its filters behind a Filters summary, and a list without filters has none', () => {
  const folded = listCard(html`<table></table>`, html`<form class="filters"></form>`).value;
  assert.match(
    folded,
    /<details class="filter-fold idle">\s*<summary>Filters<\/summary>\s*<form class="filters">/,
  );
  assert.doesNotMatch(listCard(html`<table></table>`).value, /filter-fold/);
});

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Actor } from '../src/auth/actor.ts';
import { DEMO_APOLLO_KEY, DEMO_APOLLO_URL, demoApolloFetch } from '../src/demo/enrichment.ts';
import { DEMO_USERS } from '../src/demo/seed-data.ts';
import { createApolloProvider } from '../src/enrichment/apollo.ts';
import { useEnrichment } from '../src/enrichment/config.ts';
import type { EnrichmentRuntime, ProviderInfo } from '../src/enrichment/config.ts';
import type { ProviderId } from '../src/enrichment/types.ts';
import { setup } from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';

export type Seen = {
  method: string;
  url: URL;
  headers: http.IncomingHttpHeaders;
  body: string;
};
export type Behavior = (request: Seen, response: http.ServerResponse) => boolean | void;

/**
 * A local stand-in for Apollo that records every request. By default it answers like the demo's
 * fake Apollo; a behavior may take over a request (return true) to answer something else.
 */
export async function fakeApollo(behavior?: Behavior) {
  const seen: Seen[] = [];
  const answer = demoApolloFetch();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const body = Buffer.concat(chunks).toString('utf8');
      const request = { method: req.method ?? '', url, headers: req.headers, body };
      seen.push(request);
      if (behavior?.(request, res)) {
        return;
      }
      const headers = { 'x-api-key': String(req.headers['x-api-key'] ?? '') };
      const init = { headers, method: req.method };
      void answer(`${DEMO_APOLLO_URL}${req.url}`, init).then(async (reply) => {
        res.statusCode = reply.status;
        res.setHeader('content-type', 'application/json');
        res.end(await reply.text());
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    seen,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export function infoOf(id: ProviderId, enabled: boolean, monthlyCap = 0): ProviderInfo {
  return { id, enabled, keyPresent: enabled, mapping: 'built in', monthlyCap, retainDays: 365 };
}

/** Apollo on at the given address with the demo key; RelPro and Vertical IQ off. */
export function apolloOnly(
  baseUrl: string,
  options: { monthlyCap?: number; timeoutMs?: number; maxBytes?: number } = {},
): EnrichmentRuntime {
  const { monthlyCap = 500, ...limits } = options;
  const client = createApolloProvider({ apiKey: DEMO_APOLLO_KEY, baseUrl, ...limits });
  return {
    pauseMs: 0,
    providers: {
      apollo: { info: infoOf('apollo', true, monthlyCap), client },
      relpro: { info: infoOf('relpro', false), client: null },
      viq: { info: infoOf('viq', false), client: null },
    },
  };
}

export function actorOf(demo: Demo, key: string): Actor {
  const user = DEMO_USERS.find((item) => item.key === key)!;
  const row = demo.db.prepare('SELECT id FROM users WHERE email = ?').get(user.email) as {
    id: string;
  };
  return { id: row.id, name: user.name, role: user.role };
}

export function companyId(demo: Demo, name: string): string {
  const row = demo.db.prepare('SELECT id FROM companies WHERE legal_name = ?').get(name) as {
    id: string;
  };
  return row.id;
}

/** A demo database with Apollo pointed at a fake server. */
export async function enrichmentSetup(behavior?: Behavior, options?: { monthlyCap?: number }) {
  const demo = setup();
  const apollo = await fakeApollo(behavior);
  useEnrichment(apolloOnly(apollo.baseUrl, options));
  return { demo, apollo, close: () => apollo.close() };
}

/**
 * The demo Microsoft provider: one `fetch` that stands in for the token endpoint and Graph, with
 * no network. Calendar, OneDrive and sending add their handlers to `handlers` as they land.
 */
import { createHash } from 'node:crypto';
import type { EntraConfig } from '../auth/actor.ts';
import { ACCESS_PREFIX, demoGraphResponse } from './graph.ts';
import type { Clock } from './graph.ts';
import { DemoCalendar } from './calendar.ts';
import { DemoDrives } from './drive.ts';
import { demoSitesResponse } from './library.ts';
import { DemoSend } from './send.ts';

/** A made-up tenant; it only has to be well formed. */
export const DEMO_ENTRA: EntraConfig = {
  tenantId: '00000000-0000-4000-8000-00000000d3a0',
  clientId: '00000000-0000-4000-8000-00000000d3a1',
  clientSecret: 'demo-secret',
  publicOrigin: 'http://localhost:3000',
};

/** Seals the demo's fake refresh tokens; fixed, so a restarted demo still opens its own data. */
export const DEMO_MAIL_KEY = createHash('sha256').update('crm-demo-mail-key').digest();

export const REFRESH_PREFIX = 'demo-refresh:';

type Handler = (url: string, init: RequestInit | undefined, now: Date) => Response | null;

function tokenResponse(url: string, init: RequestInit | undefined): Response | null {
  if (!url.startsWith(`https://login.microsoftonline.com/${DEMO_ENTRA.tenantId}/`)) {
    return null;
  }
  const form = new URLSearchParams(String(init?.body ?? ''));
  const refresh = form.get('refresh_token') ?? '';
  if (!refresh.startsWith(REFRESH_PREFIX)) {
    return Response.json({ error: 'invalid_grant' }, { status: 400 });
  }
  const mailbox = refresh.slice(REFRESH_PREFIX.length);
  return Response.json({ access_token: `${ACCESS_PREFIX}${mailbox}`, expires_in: 3600 });
}

export type DemoMicrosoft = { fetch: typeof fetch };

export function createDemoMicrosoft(clock: Clock = () => new Date()): DemoMicrosoft {
  const sends = new DemoSend();
  const mail: Handler = (url, init, now) =>
    demoGraphResponse(url, init, now, (mailbox) => sends.sentFor(mailbox));
  const handlers: Handler[] = [
    tokenResponse,
    new DemoDrives().respond,
    (url) => demoSitesResponse(url),
    new DemoCalendar().respond,
    sends.respond,
    mail,
  ];
  const demoFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const now = clock();
    for (const handler of handlers) {
      const response = handler(url, init, now);
      if (response) {
        return Promise.resolve(response);
      }
    }
    return Promise.resolve(
      new Response('The demo has no such Microsoft endpoint', { status: 404 }),
    );
  };
  return { fetch: demoFetch as typeof fetch };
}

export const demoMicrosoft: DemoMicrosoft = createDemoMicrosoft();

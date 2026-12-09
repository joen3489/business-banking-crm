import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { MAIL_ACTOR, MAIL_CONNECT_ACTOR } from '../src/commands/mail.ts';
import type { SyncDeps } from '../src/mail/sync-runner.ts';
import { mailAad, sealSecret } from '../src/mail/seal.ts';
import { ENTRA, FakeIdp } from './fake-idp.ts';
import { run } from './helpers.ts';

export const MAIL_KEY = randomBytes(32);
export const STAFF_DOMAINS = ['cu.example'];
export const GRAPH_URL = 'https://graph.microsoft.com/v1.0';

type Responder = () => Response;
type Queued = { test: (url: string) => boolean; respond: Responder };

/** A Graph message as the API returns it; override any field. */
export function graphMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const id = randomUUID();
  return {
    id,
    internetMessageId: `<${id}@mail.test>`,
    conversationId: 'conversation-1',
    subject: 'Checking in',
    from: { emailAddress: { address: 'owner@acme.example', name: 'Acme Owner' } },
    toRecipients: [{ emailAddress: { address: 'banker@cu.example', name: 'Banker' } }],
    ccRecipients: [],
    sentDateTime: '2026-12-01T15:00:00Z',
    receivedDateTime: '2026-12-01T15:00:05Z',
    body: { contentType: 'text', content: 'Hello, can we talk about the line of credit?' },
    categories: [],
    isDraft: false,
    ...overrides,
  };
}

export function deltaPage(
  items: Record<string, unknown>[],
  link: { next?: string; delta?: string },
): Response {
  return Response.json({
    value: items,
    ...(link.next ? { '@odata.nextLink': link.next } : {}),
    ...(link.delta ? { '@odata.deltaLink': link.delta } : {}),
  });
}

/** Stands in for Graph mail and, for everything else, the fake identity provider. */
export class FakeGraph {
  readonly idp = new FakeIdp();
  readonly requests: { url: string; headers: Record<string, string> }[] = [];
  private readonly queue: Queued[] = [];

  /** Answers the next request whose URL contains `part`. */
  on(part: string, respond: Responder): void {
    this.queue.push({ test: (url) => url.includes(part), respond });
  }

  get mailRequests(): string[] {
    return this.requests.map((request) => request.url);
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (!url.startsWith(GRAPH_URL) || url.includes('/me?')) {
      return this.idp.fetch(input, init);
    }
    this.requests.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
    const index = this.queue.findIndex((entry) => entry.test(url));
    if (index < 0) {
      return new Response('unscripted', { status: 500 });
    }
    return this.queue.splice(index, 1)[0]!.respond();
  };
}

export type Connected = { connectionId: string; deps: SyncDeps; graph: FakeGraph };

/** Connects an actor's mailbox with a sealed refresh token the fake identity provider honours. */
export function connectMailbox(
  db: DatabaseSync,
  actor: Actor,
  graph: FakeGraph,
  mailbox = 'banker@cu.example',
): Connected {
  const connectionId = randomUUID();
  const refresh = `seed-${connectionId}`;
  graph.idp.validRefreshTokens.add(refresh);
  db.prepare('UPDATE users SET entra_oid = ? WHERE id = ?').run(`oid-${actor.id}`, actor.id);
  run(db, MAIL_CONNECT_ACTOR, 'mail.connect', {
    id: connectionId,
    userId: actor.id,
    mailbox,
    entraOid: `oid-${actor.id}`,
    sealedRefreshToken: sealSecret(refresh, MAIL_KEY, mailAad(actor.id, connectionId)),
  });
  const deps: SyncDeps = {
    entra: ENTRA,
    fetch: graph.fetch as typeof fetch,
    mailKey: MAIL_KEY,
    staffDomains: STAFF_DOMAINS,
  };
  return { connectionId, deps, graph };
}

export { MAIL_ACTOR };

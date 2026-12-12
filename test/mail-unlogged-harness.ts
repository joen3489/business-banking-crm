import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { syncConnection } from '../src/mail/sync-runner.ts';
import type { SyncDeps } from '../src/mail/sync-runner.ts';
import { ENTRA } from './fake-idp.ts';
import {
  FakeGraph,
  MAIL_KEY,
  STAFF_DOMAINS,
  connectMailbox,
  deltaPage,
  graphMessage,
} from './fake-graph.ts';
import { BANKER, freshDatabase, run } from './helpers.ts';

const DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders';
export const DAY = 86_400_000;
let round = 0;

export type Env = {
  db: DatabaseSync;
  server: Server;
  base: string;
  graph: FakeGraph;
  id: string;
  deps: SyncDeps;
};

export async function start(): Promise<Env> {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const options = {
    entra: ENTRA,
    fetch: graph.fetch as typeof fetch,
    mailKey: MAIL_KEY,
    staffDomains: STAFF_DOMAINS,
  };
  const server = createApp(db, 'entra', options);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const connected = connectMailbox(db, BANKER, graph);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { db, server, base, graph, id: connected.connectionId, deps: connected.deps };
}

type Session = { cookie: string; csrf: string };

export function sessionFor(env: Env, actor: Actor): Session {
  const token = createSession(env.db, actor.id);
  const row = env.db.prepare('SELECT csrf_token FROM sessions WHERE user_id = ?').get(actor.id) as {
    csrf_token: string;
  };
  return { cookie: `crm_session=${token}`, csrf: String(row.csrf_token) };
}

export function get(env: Env, session: Session, path: string) {
  return fetch(`${env.base}${path}`, { redirect: 'manual', headers: { cookie: session.cookie } });
}

export function post(
  env: Env,
  session: Session,
  path: string,
  fields: Record<string, string> = {},
) {
  return fetch(`${env.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: session.cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      _csrf: session.csrf,
      idempotencyKey: randomUUID(),
      ...fields,
    }).toString(),
  });
}

export function turnOn(env: Env): void {
  run(env.db, BANKER, 'mailUnlogged.setting', { enabled: true });
}

export async function sync(
  env: Env,
  inbox: Record<string, unknown>[],
  sent: Record<string, unknown>[] = [],
) {
  round += 1;
  env.graph.on('mailFolders/inbox', () => deltaPage(inbox, { delta: `${DELTA}/inbox/u${round}` }));
  env.graph.on('mailFolders/sentitems', () =>
    deltaPage(sent, { delta: `${DELTA}/sentitems/u${round}` }),
  );
  return syncConnection(env.db, env.id, env.deps);
}

export function recent(daysAgo = 1): string {
  return new Date(Date.now() - daysAgo * DAY).toISOString();
}

export function stranger(overrides: Record<string, unknown> = {}) {
  return graphMessage({
    subject: 'Referral for a new client',
    from: { emailAddress: { address: 'Lee@Cpa-Firm.example', name: 'Lee Parker' } },
    receivedDateTime: recent(),
    sentDateTime: recent(),
    ...overrides,
  });
}

export function kept(db: DatabaseSync) {
  return db.prepare('SELECT * FROM mail_unlogged ORDER BY created_at').all() as Record<
    string,
    string | null
  >[];
}

export function addContact(db: DatabaseSync, name: string, email: string): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO contacts (id, display_name, name_normalized, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'test', ?, ?)`,
  ).run(id, name, name.toLowerCase(), now, now);
  db.prepare(
    `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, created_at, updated_at)
     VALUES (?, ?, 'email', ?, ?, ?, ?)`,
  ).run(randomUUID(), id, email, email, now, now);
  return id;
}

export function addCompany(db: DatabaseSync, name: string, website: string): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO companies (id, legal_name, name_normalized, website, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'test', ?, ?)`,
  ).run(id, name, name.toLowerCase(), website, now, now);
  return id;
}

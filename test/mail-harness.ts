import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { ENTRA, FakeIdp } from './fake-idp.ts';
import { ADMIN, ANALYST, BANKER, OTHER_BANKER, freshDatabase } from './helpers.ts';

export const KEY = randomBytes(32);

export type Harness = { db: DatabaseSync; idp: FakeIdp; server: Server; base: string };

export async function start(mailKey: Buffer | null = KEY): Promise<Harness> {
  const db = freshDatabase();
  for (const actor of [BANKER, OTHER_BANKER, ADMIN, ANALYST]) {
    db.prepare('UPDATE users SET entra_oid = ? WHERE id = ?').run(`oid-${actor.id}`, actor.id);
  }
  const idp = new FakeIdp();
  const options = { entra: ENTRA, fetch: idp.fetch as typeof fetch, mailKey };
  const server = createApp(db, 'entra', options);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, idp, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export type Session = { cookie: string; csrf: string };

export function sessionFor(harness: Harness, actor: Actor): Session {
  const token = createSession(harness.db, actor.id);
  const row = harness.db.prepare('SELECT csrf_token FROM sessions WHERE user_id = ?').get(actor.id);
  return { cookie: `crm_session=${token}`, csrf: String(row?.csrf_token) };
}

export function get(harness: Harness, session: Session, path: string) {
  return fetch(`${harness.base}${path}`, {
    redirect: 'manual',
    headers: { cookie: session.cookie },
  });
}

export function post(harness: Harness, session: Session, path: string) {
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: session.cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ _csrf: session.csrf }).toString(),
  });
}

/** Starts consent as `actor` and returns the callback path for a code that redeems `claims`. */
export async function consentCallback(
  harness: Harness,
  session: Session,
  claims: Record<string, unknown>,
) {
  const started = await post(harness, session, '/me/outlook/connect');
  assert.equal(started.status, 303);
  const authorize = started.headers.get('location') ?? '';
  const login = (started.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  session.cookie = `${session.cookie.split('; crm_login=')[0]}; ${login}`;
  const code = harness.idp.issueCode(authorize, claims);
  const state = new URL(authorize).searchParams.get('state') ?? '';
  return {
    authorize,
    path: `/me/outlook/callback?code=${code}&state=${encodeURIComponent(state)}`,
  };
}

export function connection(db: DatabaseSync, userId: string) {
  return db.prepare('SELECT * FROM mail_connections WHERE user_id = ?').get(userId);
}

export async function connected(harness: Harness): Promise<string> {
  const session = sessionFor(harness, BANKER);
  const { path } = await consentCallback(harness, session, { oid: 'oid-test-banker' });
  await get(harness, session, path);
  return (connection(harness.db, BANKER.id) as { id: string }).id;
}

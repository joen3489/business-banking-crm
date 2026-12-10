import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';

export type Reply = { status: number; text: string; location: string | null };

export type Client = {
  get: (actor: Actor, path: string) => Promise<Reply>;
  post: (actor: Actor, path: string, fields?: Record<string, string>) => Promise<Reply>;
  /** A JSON command request to the API, with the session's CSRF header. */
  command: (actor: Actor, body: unknown) => Promise<Reply>;
  close: () => void;
};

type Session = { cookie: string; csrf: string };

/** One session per actor, made when first needed; `forget` drops it (after a sign-out). */
function sessionStore(db: DatabaseSync) {
  const sessions = new Map<string, Session>();
  return {
    of(actor: Actor): Session {
      let session = sessions.get(actor.id);
      if (!session) {
        const token = createSession(db, actor.id);
        const row = db
          .prepare('SELECT csrf_token FROM sessions WHERE user_id = ? ORDER BY rowid DESC')
          .get(actor.id) as { csrf_token: string };
        session = { cookie: `crm_session=${token}`, csrf: row.csrf_token };
        sessions.set(actor.id, session);
      }
      return session;
    },
    forget(actor: Actor): void {
      sessions.delete(actor.id);
    },
  };
}

async function toReply(response: Response): Promise<Reply> {
  return {
    status: response.status,
    text: await response.text(),
    location: response.headers.get('location'),
  };
}

/** One app server over `db`, signing requests in as any actor. */
export async function startClient(db: DatabaseSync): Promise<Client> {
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sessions = sessionStore(db);
  const send = async (actor: Actor, path: string, init: RequestInit & { headers?: object }) =>
    toReply(
      await fetch(base + path, {
        ...init,
        headers: { cookie: sessions.of(actor).cookie, ...init.headers },
        redirect: 'manual',
      }),
    );
  return {
    get: (actor, path) => send(actor, path, {}),
    post: (actor, path, fields = {}) => {
      const body = new URLSearchParams({
        _csrf: sessions.of(actor).csrf,
        idempotencyKey: randomUUID(),
        ...fields,
      });
      const reply = send(actor, path, {
        method: 'POST',
        headers: {
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      });
      if (path === '/sign-out') {
        sessions.forget(actor);
      }
      return reply;
    },
    command: (actor, body) =>
      send(actor, '/api/commands', {
        method: 'POST',
        headers: {
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
          'x-csrf-token': sessions.of(actor).csrf,
        },
        body: JSON.stringify(body),
      }),
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor, Role } from './actor.ts';
import { loadSight } from './sight.ts';

export const SESSION_COOKIE = 'crm_session';
export const SESSION_HOURS = 10;
export const IDLE_MINUTES = 30;
const TOUCH_SECONDS = 60;

export type CurrentSession = {
  actor: Actor;
  csrfToken: string;
  tokenHash: string | null;
};

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function tokensMatch(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      return rest.join('=');
    }
  }
  return undefined;
}

/** Starts a session for a user and returns the cookie token; only its hash is stored. */
export function createSession(db: DatabaseSync, userId: string): string {
  const created = new Date();
  const expires = new Date(created.getTime() + SESSION_HOURS * 3600 * 1000);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?').run(
    userId,
    created.toISOString(),
  );
  const token = randomBytes(32).toString('hex');
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    hashToken(token),
    userId,
    randomBytes(32).toString('hex'),
    created.toISOString(),
    expires.toISOString(),
    created.toISOString(),
  );
  return token;
}

type SessionRow = {
  csrf_token: string;
  last_seen_at: string;
  user_id: string;
  display_name: string;
  role: Role;
};

/** The session for a cookie token, or null when it is unknown, expired, or its user is not active. */
export function findSession(db: DatabaseSync, token: string | undefined): CurrentSession | null {
  if (!token) {
    return null;
  }
  const tokenHash = hashToken(token);
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const idleCutoff = new Date(nowDate.getTime() - IDLE_MINUTES * 60 * 1000).toISOString();
  const row = db
    .prepare(
      `SELECT s.csrf_token, s.last_seen_at, u.id AS user_id, u.display_name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND s.last_seen_at > ? AND u.status = 'active'`,
    )
    .get(tokenHash, now, idleCutoff) as SessionRow | undefined;
  if (!row) {
    return null;
  }
  const touchCutoff = new Date(nowDate.getTime() - TOUCH_SECONDS * 1000).toISOString();
  if (row.last_seen_at <= touchCutoff) {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, tokenHash);
  }
  const actor: Actor = { id: row.user_id, name: row.display_name, role: row.role };
  actor.sight = loadSight(db, actor);
  return {
    actor,
    csrfToken: row.csrf_token,
    tokenHash,
  };
}

export function deleteSession(db: DatabaseSync, tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

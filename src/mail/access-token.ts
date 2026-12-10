import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EntraConfig } from '../auth/actor.ts';
import { postToTokenEndpoint } from '../auth/entra.ts';
import type { Fetcher } from '../auth/jwks.ts';
import { MAIL_ACTOR } from '../commands/mail.ts';
import { runCommand } from '../commands/index.ts';
import { OUTLOOK_SCOPES } from './consent.ts';
import { mailAad, openSecret, sealSecret } from './seal.ts';

const TOKEN_TIMEOUT_MS = 30_000;

export const RECONNECT_REASON = 'Reconnect needed';

export type MailDeps = { entra: EntraConfig; fetch: Fetcher; mailKey: Buffer };

/** The connection needs the banker to connect again; it has been paused. */
export class ReconnectNeededError extends Error {
  readonly connectionId: string;

  constructor(connectionId: string) {
    super(RECONNECT_REASON);
    this.name = 'ReconnectNeededError';
    this.connectionId = connectionId;
  }
}

/** The connection is not active, or Microsoft could not be reached; try later. */
export class AccessTokenUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccessTokenUnavailableError';
  }
}

type Stored = { user_id: string; status: string; sealed_refresh_token: string | null };

/** The stored token of a connection whose user is still active. */
function readStored(db: DatabaseSync, connectionId: string): Stored | undefined {
  return db
    .prepare(
      `SELECT c.user_id, c.status, t.sealed_refresh_token
       FROM mail_connections c
       JOIN users u ON u.id = c.user_id AND u.status = 'active'
       LEFT JOIN mail_tokens t ON t.connection_id = c.id
       WHERE c.id = ?`,
    )
    .get(connectionId) as Stored | undefined;
}

/**
 * Pauses an active connection that still holds the token that was used; one already paused or
 * disconnected is left as it is, and one reconnected in the meantime is not paused.
 */
function pauseForReconnect(
  db: DatabaseSync,
  stored: Stored,
  connectionId: string,
  reason: string,
): never {
  const row = db
    .prepare(
      `SELECT c.status, t.sealed_refresh_token AS sealed FROM mail_connections c
       LEFT JOIN mail_tokens t ON t.connection_id = c.id WHERE c.id = ?`,
    )
    .get(connectionId) as { status: string; sealed: string | null } | undefined;
  if (row?.status === 'active' && row.sealed !== stored.sealed_refresh_token) {
    throw new AccessTokenUnavailableError('The Outlook connection changed during sync; try again');
  }
  if (row?.status === 'active') {
    runCommand(db, MAIL_ACTOR, {
      command: 'mail.pause',
      idempotencyKey: randomUUID(),
      input: { id: connectionId, reason },
    });
  }
  throw new ReconnectNeededError(connectionId);
}

type Rotation = { connectionId: string; aad: string; currentSealed: string; key: Buffer };

/** A refresh may hand back a new refresh token; it replaces the old one, only if that is still stored. */
function storeRotated(db: DatabaseSync, rotation: Rotation, body: Record<string, unknown>): void {
  const next = body.refresh_token;
  if (typeof next !== 'string') {
    return;
  }
  db.prepare(
    `UPDATE mail_tokens SET sealed_refresh_token = ?, updated_at = ?
     WHERE connection_id = ? AND sealed_refresh_token = ?`,
  ).run(
    sealSecret(next, rotation.key, rotation.aad),
    new Date().toISOString(),
    rotation.connectionId,
    rotation.currentSealed,
  );
}

/** The refresh token is valid, but the user has not agreed to the scope asked for (files). */
export class ScopeNotGrantedError extends Error {
  constructor() {
    super('The Outlook connection has not been given this permission');
    this.name = 'ScopeNotGrantedError';
  }
}

function refuseScope(): never {
  throw new ScopeNotGrantedError();
}

export type TokenOptions = { scope?: string; pauseOnReauth?: boolean };

export type AccessToken = { accessToken: string; expiresAt: string };

const REAUTH_ERRORS = ['invalid_grant', 'interaction_required', 'consent_required'];
function needsReauth(body: Record<string, unknown> | null): boolean {
  return typeof body?.error === 'string' && REAUTH_ERRORS.includes(body.error);
}

const UNREADABLE_REASON = 'Stored token unreadable';

function unsealOrPause(db: DatabaseSync, connectionId: string, stored: Stored, key: Buffer) {
  try {
    return openSecret(
      stored.sealed_refresh_token ?? '',
      key,
      mailAad(stored.user_id, connectionId),
    );
  } catch {
    return pauseForReconnect(db, stored, connectionId, UNREADABLE_REASON);
  }
}

function requestToken(deps: MailDeps, refreshToken: string, scope = OUTLOOK_SCOPES) {
  const timed: MailDeps = {
    ...deps,
    fetch: (url, init) =>
      deps.fetch(url, { ...init, signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS) }),
  };
  return postToTokenEndpoint(timed, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope,
  });
}

function expiryOf(body: Record<string, unknown>): string {
  const seconds = typeof body.expires_in === 'number' ? body.expires_in : 3600;
  return new Date(Date.now() + seconds * 1000).toISOString();
}

/**
 * A fresh Graph access token for a connection, from its sealed refresh token. A rotated refresh
 * token is sealed and stored; `invalid_grant`, `interaction_required`, `consent_required` or an
 * unreadable stored token pause the connection, unless `pauseOnReauth` is false (a scope the
 * banker has not yet agreed to), which throws `ScopeNotGrantedError` and leaves mail running.
 */
export async function accessTokenFor(
  db: DatabaseSync,
  connectionId: string,
  deps: MailDeps,
  options: TokenOptions = {},
): Promise<AccessToken> {
  const stored = readStored(db, connectionId);
  if (stored?.status !== 'active' || !stored.sealed_refresh_token) {
    throw new AccessTokenUnavailableError('The Outlook connection is not active');
  }
  const refreshToken = unsealOrPause(db, connectionId, stored, deps.mailKey);
  const { ok, body } = await requestToken(deps, refreshToken, options.scope);
  if (needsReauth(body)) {
    return options.pauseOnReauth === false
      ? refuseScope()
      : pauseForReconnect(db, stored, connectionId, RECONNECT_REASON);
  }
  if (!ok || typeof body?.access_token !== 'string') {
    throw new AccessTokenUnavailableError('Microsoft did not return an access token');
  }
  const aad = mailAad(stored.user_id, connectionId);
  const currentSealed = stored.sealed_refresh_token;
  storeRotated(db, { connectionId, aad, currentSealed, key: deps.mailKey }, body);
  return { accessToken: body.access_token, expiresAt: expiryOf(body) };
}

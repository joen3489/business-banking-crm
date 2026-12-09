import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EntraConfig } from '../auth/actor.ts';
import { postToTokenEndpoint } from '../auth/entra.ts';
import type { Fetcher } from '../auth/jwks.ts';
import { MAIL_ACTOR } from '../commands/mail.ts';
import { runCommand } from '../commands/index.ts';
import { OUTLOOK_SCOPES } from './consent.ts';
import { mailAad, openSecret, sealSecret } from './seal.ts';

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

function readStored(db: DatabaseSync, connectionId: string): Stored | undefined {
  return db
    .prepare(
      `SELECT c.user_id, c.status, t.sealed_refresh_token
       FROM mail_connections c LEFT JOIN mail_tokens t ON t.connection_id = c.id
       WHERE c.id = ?`,
    )
    .get(connectionId) as Stored | undefined;
}

function pauseForReconnect(db: DatabaseSync, connectionId: string): never {
  runCommand(db, MAIL_ACTOR, {
    command: 'mail.pause',
    idempotencyKey: randomUUID(),
    input: { id: connectionId, reason: RECONNECT_REASON },
  });
  throw new ReconnectNeededError(connectionId);
}

type Rotation = { connectionId: string; aad: string; current: string; key: Buffer };

/** A refresh may hand back a new refresh token; it replaces the old one, sealed. */
function storeRotated(db: DatabaseSync, rotation: Rotation, body: Record<string, unknown>): void {
  const next = body.refresh_token;
  if (typeof next !== 'string' || next === rotation.current) {
    return;
  }
  db.prepare(
    'UPDATE mail_tokens SET sealed_refresh_token = ?, updated_at = ? WHERE connection_id = ?',
  ).run(
    sealSecret(next, rotation.key, rotation.aad),
    new Date().toISOString(),
    rotation.connectionId,
  );
}

export type AccessToken = { accessToken: string; expiresAt: string };

/**
 * A fresh Graph access token for a connection, from its sealed refresh token. A rotated refresh
 * token is sealed and stored; `invalid_grant` pauses the connection with "Reconnect needed".
 */
export async function accessTokenFor(
  db: DatabaseSync,
  connectionId: string,
  deps: MailDeps,
): Promise<AccessToken> {
  const stored = readStored(db, connectionId);
  if (stored?.status !== 'active' || !stored.sealed_refresh_token) {
    throw new AccessTokenUnavailableError('The Outlook connection is not active');
  }
  const aad = mailAad(stored.user_id, connectionId);
  const refreshToken = openSecret(stored.sealed_refresh_token, deps.mailKey, aad);
  const { ok, body } = await postToTokenEndpoint(deps, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: OUTLOOK_SCOPES,
  });
  if (body?.error === 'invalid_grant') {
    return pauseForReconnect(db, connectionId);
  }
  if (!ok || typeof body?.access_token !== 'string') {
    throw new AccessTokenUnavailableError('Microsoft did not return an access token');
  }
  storeRotated(db, { connectionId, aad, current: refreshToken, key: deps.mailKey }, body);
  const seconds = typeof body.expires_in === 'number' ? body.expires_in : 3600;
  return {
    accessToken: body.access_token,
    expiresAt: new Date(Date.now() + seconds * 1000).toISOString(),
  };
}

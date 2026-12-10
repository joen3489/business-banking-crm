import type { DatabaseSync } from 'node:sqlite';
import type { Actor, AuthRuntime } from '../auth/actor.ts';
import { DEMO_ENTRA, DEMO_MAIL_KEY, demoMicrosoft } from '../demo/microsoft.ts';
import {
  AccessTokenUnavailableError,
  ReconnectNeededError,
  ScopeNotGrantedError,
  accessTokenFor,
} from '../mail/access-token.ts';
import type { MailDeps } from '../mail/access-token.ts';
import { FILES_SCOPE, libraryScope } from '../mail/consent.ts';
import { filesClient } from './files.ts';
import type { FilesClient } from './files.ts';

export type ViewerFiles =
  { status: 'ok'; client: FilesClient } | { status: 'not-connected' | 'reconnect' | 'unavailable' };

export function depsFor(auth: AuthRuntime): MailDeps | null {
  if (auth.mode === 'demo') {
    return {
      entra: DEMO_ENTRA,
      fetch: auth.fetch ?? demoMicrosoft.fetch,
      mailKey: auth.mailKey ?? DEMO_MAIL_KEY,
    };
  }
  return auth.entra && auth.fetch && auth.mailKey
    ? { entra: auth.entra, fetch: auth.fetch, mailKey: auth.mailKey }
    : null;
}

/**
 * A OneDrive client for the signed-in person, from their own Outlook connection and nobody
 * else's. Microsoft then decides what they may see. Asking for the files permission never pauses
 * mail: a connection that lacks it answers `reconnect`.
 */
export async function viewerFiles(
  db: DatabaseSync,
  auth: AuthRuntime,
  actor: Actor,
  scope: string = FILES_SCOPE,
): Promise<ViewerFiles> {
  const connection = db
    .prepare(
      "SELECT id, status FROM mail_connections WHERE user_id = ? AND status <> 'disconnected'",
    )
    .get(actor.id) as { id: string; status: string } | undefined;
  const deps = depsFor(auth);
  if (!connection || !deps) {
    return { status: 'not-connected' };
  }
  if (connection.status !== 'active') {
    return { status: 'reconnect' };
  }
  try {
    const token = await accessTokenFor(db, connection.id, deps, {
      scope: `${scope} offline_access`,
      pauseOnReauth: false,
    });
    return { status: 'ok', client: filesClient(deps.fetch, token.accessToken) };
  } catch (error) {
    if (error instanceof ScopeNotGrantedError || error instanceof ReconnectNeededError) {
      return { status: 'reconnect' };
    }
    if (error instanceof AccessTokenUnavailableError) {
      return { status: 'unavailable' };
    }
    throw error;
  }
}

/** A client for the team library: the same connection, asked for the library permission instead. */
export function viewerLibrary(
  db: DatabaseSync,
  auth: AuthRuntime,
  actor: Actor,
): Promise<ViewerFiles> {
  return viewerFiles(db, auth, actor, libraryScope());
}

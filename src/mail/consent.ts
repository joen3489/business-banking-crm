import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor, AuthRuntime } from '../auth/actor.ts';
import { OUTLOOK_RETURN_PREFIX, beginAuthorize, consumeLogin, redeemCode } from '../auth/entra.ts';
import type { BegunLogin } from '../auth/entra.ts';
import { requireIdp } from '../auth/entra.ts';
import type { Idp } from '../auth/entra.ts';
import { verifyIdToken } from '../auth/id-token.ts';
import { runCommand } from '../commands/index.ts';
import { MAIL_CONNECT_ACTOR } from '../commands/mail.ts';
import { AppError } from '../errors.ts';
import { mailAad, sealSecret } from './seal.ts';

/** Read-only mail; sending is a separate permission, asked for only when `CRM_MS_SEND=1`. */
export const OUTLOOK_SCOPES = 'openid profile offline_access User.Read Mail.Read';
export const FILES_SCOPE = 'Files.ReadWrite';
export const SEND_SCOPE = 'Mail.Send';

/** True when OneDrive files are on: `CRM_MS_FILES=1`, or always in demo mode. */
export function filesEnabled(
  auth: { mode: string },
  env: Record<string, string | undefined> = process.env,
): boolean {
  return auth.mode === 'demo' || env.CRM_MS_FILES === '1';
}

export const CALENDAR_SCOPE = 'Calendars.Read';

/** The two permissions the team library may use; no other value is accepted. */
export const LIBRARY_SCOPES = ['Sites.Selected', 'Files.ReadWrite.All'] as const;
export type LibraryScope = (typeof LIBRARY_SCOPES)[number];

/** The library permission: `CRM_MS_LIBRARY_SCOPE`, default `Sites.Selected`; anything else throws. */
export function libraryScope(env: Record<string, string | undefined> = process.env): LibraryScope {
  const value = env.CRM_MS_LIBRARY_SCOPE?.trim() || LIBRARY_SCOPES[0];
  const found = LIBRARY_SCOPES.find((scope) => scope === value);
  if (!found) {
    throw new Error(`CRM_MS_LIBRARY_SCOPE must be ${LIBRARY_SCOPES.join(' or ')}, not "${value}".`);
  }
  return found;
}

/** True when the team library is on: `CRM_MS_LIBRARY=1`, or always in demo mode. */
export function libraryEnabled(
  auth: { mode: string },
  env: Record<string, string | undefined> = process.env,
): boolean {
  return auth.mode === 'demo' || env.CRM_MS_LIBRARY === '1';
}

/** Each optional permission, the flag that turns it on and the scope it adds: one line per feature. */
const OPTIONAL_SCOPES: readonly (readonly [flag: string, scope: string])[] = [
  ['CRM_MS_FILES', FILES_SCOPE],
  ['CRM_MS_CALENDAR', CALENDAR_SCOPE],
  ['CRM_MS_SEND', SEND_SCOPE],
];

/** True when calendar sync is on: `CRM_MS_CALENDAR=1`, or always in demo mode. */
export function calendarEnabled(
  auth: { mode: string },
  env: Record<string, string | undefined> = process.env,
): boolean {
  return auth.mode === 'demo' || env.CRM_MS_CALENDAR === '1';
}

/** True when sending from the CRM is on: `CRM_MS_SEND=1`, or always in demo mode. */
export function sendEnabled(
  auth: { mode: string },
  env: Record<string, string | undefined> = process.env,
): boolean {
  return auth.mode === 'demo' || env.CRM_MS_SEND === '1';
}

/** What consent asks for: the mail scopes, plus each optional scope whose flag is on. */
export function outlookScopes(env: Record<string, string | undefined> = process.env): string {
  const extra = OPTIONAL_SCOPES.flatMap(([flag, scope]) => (env[flag] === '1' ? [scope] : []));
  if (env.CRM_MS_LIBRARY === '1') {
    extra.push(libraryScope(env));
  }
  return [OUTLOOK_SCOPES, ...extra].join(' ');
}

export const CONSENT_CALLBACK_PATH = '/me/outlook/callback';
/** The path of the `crm_login` cookie that binds a consent to its browser. */
export const CONSENT_COOKIE_PATH = '/me/outlook';
const GRAPH_ME = 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName';

export const UNAVAILABLE_MESSAGE = 'Outlook connection is not available on this server.';

/** True when this server can run the consent flow: Entra sign-in plus a mail key (or demo mode). */
export function outlookAvailable(auth: AuthRuntime): boolean {
  if (auth.mode === 'demo') {
    return Boolean(auth.fetch && auth.mailKey);
  }
  return Boolean(auth.entra && auth.fetch && auth.keys && auth.mailKey);
}

function requireAvailable(auth: AuthRuntime): void {
  if (!outlookAvailable(auth)) {
    throw new AppError(404, UNAVAILABLE_MESSAGE);
  }
}

function userEmail(db: DatabaseSync, userId: string): string {
  const row = db.prepare('SELECT email FROM users WHERE id = ?').get(userId) as
    { email: string } | undefined;
  return row?.email ?? '';
}

/** Starts consent for the signed-in user: its own state, nonce and PKCE row, tagged to that user. */
export function beginConsent(db: DatabaseSync, auth: AuthRuntime, actor: Actor): BegunLogin {
  requireAvailable(auth);
  return beginAuthorize(db, auth.entra!, {
    returnTo: `${OUTLOOK_RETURN_PREFIX}${actor.id}`,
    scope: outlookScopes(),
    redirectPath: CONSENT_CALLBACK_PATH,
    extra: { prompt: 'select_account', login_hint: userEmail(db, actor.id) },
  });
}

type GraphMe = { mail?: unknown; userPrincipalName?: unknown };

/** The mailbox address, read with the new access token. */
async function readMailbox(fetcher: typeof fetch, accessToken: string): Promise<string> {
  const response = await fetcher(GRAPH_ME, { headers: { Authorization: `Bearer ${accessToken}` } });
  const body = (await response.json().catch(() => null)) as GraphMe | null;
  const address = [body?.mail, body?.userPrincipalName].find(
    (value): value is string => typeof value === 'string' && value.includes('@'),
  );
  if (!response.ok || !address) {
    throw new AppError(502, 'Microsoft did not return your mailbox address. Please try again.');
  }
  return address.toLowerCase();
}

function ownOid(db: DatabaseSync, userId: string): string | null {
  const row = db.prepare('SELECT entra_oid FROM users WHERE id = ?').get(userId) as
    { entra_oid: string | null } | undefined;
  return row?.entra_oid ?? null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

type ConsentTokens = { idToken: string; accessToken: string; refreshToken: string };

/** Redeems the code; a refresh token (offline_access) is required. */
async function redeemTokens(idp: Idp, code: string, verifier: string): Promise<ConsentTokens> {
  const { ok, body } = await redeemCode(idp, code, verifier, CONSENT_CALLBACK_PATH);
  const idToken = text(body?.id_token);
  const accessToken = text(body?.access_token);
  const refreshToken = text(body?.refresh_token);
  if (!ok || !idToken || !accessToken || !refreshToken) {
    throw new AppError(400, 'Microsoft did not complete the connection', 'token_exchange_failed');
  }
  return { idToken, accessToken, refreshToken };
}

/** The callback: state, code exchange, id_token checks, own-account check, then `mail.connect`. */
export async function completeConsent(
  db: DatabaseSync,
  auth: AuthRuntime,
  actor: Actor,
  params: { state: string; code: string; browserToken: string | undefined },
): Promise<void> {
  requireAvailable(auth);
  const idp = requireIdp(auth);
  const login = consumeLogin(db, params.state, 'outlook', params.browserToken);
  if (login.return_to !== `${OUTLOOK_RETURN_PREFIX}${actor.id}`) {
    throw new AppError(400, 'This sign-in has expired. Please start again.', 'bad_state');
  }
  const tokens = await redeemTokens(idp, params.code, login.code_verifier);
  const { tenantId, clientId } = idp.entra;
  const claims = await verifyIdToken(tokens.idToken, idp.keys, {
    tenantId,
    clientId,
    nonce: login.nonce,
  });
  if (ownOid(db, actor.id) !== claims.oid) {
    throw new AppError(
      403,
      'Connect your own mailbox: the Microsoft account you chose is not the one you signed in with.',
      'wrong_account',
    );
  }
  const mailbox = await readMailbox(idp.fetch, tokens.accessToken);
  const existing = db.prepare('SELECT id FROM mail_connections WHERE user_id = ?').get(actor.id) as
    { id: string } | undefined;
  const id = existing?.id ?? randomUUID();
  runCommand(db, MAIL_CONNECT_ACTOR, {
    command: 'mail.connect',
    idempotencyKey: randomUUID(),
    input: {
      id,
      userId: actor.id,
      mailbox,
      entraOid: claims.oid,
      sealedRefreshToken: sealSecret(tokens.refreshToken, auth.mailKey!, mailAad(actor.id, id)),
    },
  });
}

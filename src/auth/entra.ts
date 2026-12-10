import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import { SIGN_IN_ACTOR } from './actor.ts';
import type { AuthRuntime, EntraConfig, Role } from './actor.ts';
import { verifyIdToken } from './id-token.ts';
import type { IdTokenClaims } from './id-token.ts';
import type { Fetcher, KeyCache } from './jwks.ts';
import { browserMatches, newBrowserToken } from './cookies.ts';
import { hashToken } from './sessions.ts';

const LOGIN_MINUTES = 10;
const SCOPES = 'openid profile';
const MAX_OPEN_LOGINS = 1000;

export const NO_ACCESS_MESSAGE = 'Your account has not been given access to the CRM';

/** Entra app role values, lowest to highest. */
const APP_ROLES: ReadonlyArray<[value: string, role: Role]> = [
  ['CRM.Analyst', 'analyst'],
  ['CRM.Banker', 'banker'],
  ['CRM.Manager', 'manager'],
  ['CRM.Admin', 'admin'],
];

/** The highest CRM role among the token's app roles, or null when it holds none. */
export function roleFromClaims(roles: readonly string[]): Role | null {
  let found: Role | null = null;
  for (const [value, role] of APP_ROLES) {
    if (roles.includes(value)) {
      found = role;
    }
  }
  return found;
}

export function authority(entra: EntraConfig): string {
  return `https://login.microsoftonline.com/${entra.tenantId}`;
}

export function redirectUri(entra: EntraConfig): string {
  return `${entra.publicOrigin}/auth/callback`;
}

/** Where the "sign out of Microsoft too" link goes. */
export function microsoftLogoutUrl(entra: EntraConfig): string {
  const back = encodeURIComponent(`${entra.publicOrigin}/sign-in`);
  return `${authority(entra)}/oauth2/v2.0/logout?post_logout_redirect_uri=${back}`;
}

/** Only a path on this site may follow sign-in. */
export function safeReturnTo(value: string | null | undefined): string {
  const path = value ?? '';
  const local = /^\/(?![/\\])[\x21-\x7e]*$/.test(path) && path.length <= 500;
  return local && !path.startsWith('/auth/') && !path.startsWith('/sign-in') ? path : '/';
}

export type AuthorizeRequest = {
  /** Stored with the login so the callback can tell which flow started it. */
  returnTo: string;
  scope: string;
  redirectPath: string;
  extra?: Record<string, string>;
};

export type BegunLogin = {
  /** The Microsoft authorize URL to send the browser to. */
  url: string;
  /** The random value for the browser's `crm_login` cookie; only its hash is stored. */
  browserToken: string;
};

/** Records a login in flight (sign-in or Outlook consent) bound to the browser that started it. */
export function beginAuthorize(
  db: DatabaseSync,
  entra: EntraConfig,
  request: AuthorizeRequest,
): BegunLogin {
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const browserToken = newBrowserToken();
  const now = new Date();
  const expires = new Date(now.getTime() + LOGIN_MINUTES * 60 * 1000);
  db.prepare('DELETE FROM oidc_logins WHERE expires_at <= ?').run(now.toISOString());
  db.prepare(
    `INSERT INTO oidc_logins
       (state_hash, nonce, code_verifier, return_to, created_at, expires_at, browser_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    hashToken(state),
    nonce,
    verifier,
    request.returnTo,
    now.toISOString(),
    expires.toISOString(),
    hashToken(browserToken),
  );
  const query = new URLSearchParams({
    client_id: entra.clientId,
    response_type: 'code',
    redirect_uri: `${entra.publicOrigin}${request.redirectPath}`,
    response_mode: 'query',
    scope: request.scope,
    state,
    nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...request.extra,
  });
  return { url: `${authority(entra)}/oauth2/v2.0/authorize?${query.toString()}`, browserToken };
}

/**
 * Records a sign-in in flight. Expired logins are deleted first; more than 1,000 open ones is a 429,
 * so anonymous starts cannot fill the table.
 */
export function beginLogin(
  db: DatabaseSync,
  entra: EntraConfig,
  returnTo: string,
  silent = false,
): BegunLogin {
  db.prepare('DELETE FROM oidc_logins WHERE expires_at <= ?').run(new Date().toISOString());
  const open = db.prepare('SELECT count(*) AS n FROM oidc_logins').get() as { n: number };
  if (open.n > MAX_OPEN_LOGINS) {
    throw new AppError(429, 'Too many sign-ins are in progress. Please try again shortly.');
  }
  const path = safeReturnTo(returnTo);
  return beginAuthorize(db, entra, {
    returnTo: silent ? `${SILENT_RETURN_PREFIX}${path}` : path,
    scope: SCOPES,
    redirectPath: '/auth/callback',
    extra: silent ? { prompt: 'none' } : undefined,
  });
}

/** Microsoft answers a prompt=none request with one of these when the person must see a page. */
const INTERACTION_ERRORS = ['login_required', 'interaction_required', 'consent_required'];

/**
 * After a silent attempt (`prompt=none`) came back needing the person, starts one interactive login
 * for the same path. A login that was not silent is never retried, so the redirects cannot loop.
 * Returns null when the error is some other failure or the login is not a known silent one.
 */
export function retryAfterSilent(
  db: DatabaseSync,
  entra: EntraConfig,
  failure: { state: string; error: string; browserToken: string | undefined },
): BegunLogin | null {
  if (!INTERACTION_ERRORS.includes(failure.error)) {
    return null;
  }
  try {
    const login = consumeLogin(db, failure.state, 'sign-in', failure.browserToken);
    return login.return_to.startsWith(SILENT_RETURN_PREFIX)
      ? beginLogin(db, entra, login.return_to.slice(SILENT_RETURN_PREFIX.length))
      : null;
  } catch {
    return null;
  }
}

export type StoredLogin = {
  nonce: string;
  code_verifier: string;
  return_to: string;
  expires_at: string;
  browser_hash: string | null;
};

/** An Outlook consent login stores `outlook:<user id>`; a sign-in stores a local path. */
export const OUTLOOK_RETURN_PREFIX = 'outlook:';

/** A silent (`prompt=none`) sign-in stores `silent:<path>`. */
export const SILENT_RETURN_PREFIX = 'silent:';

/**
 * Uses up a login: the row is deleted whether or not it has expired, so a state works once. A state
 * started by the other flow, or by another browser (its `crm_login` cookie does not match), is refused.
 */
export function consumeLogin(
  db: DatabaseSync,
  state: string,
  purpose: 'sign-in' | 'outlook',
  browserToken: string | undefined,
): StoredLogin {
  const row = db
    .prepare('DELETE FROM oidc_logins WHERE state_hash = ? RETURNING *')
    .get(hashToken(state)) as StoredLogin | undefined;
  const isOutlook = row?.return_to.startsWith(OUTLOOK_RETURN_PREFIX) === true;
  const wrongFlow = isOutlook !== (purpose === 'outlook');
  const expired = !row || row.expires_at <= new Date().toISOString();
  if (!row || wrongFlow || expired || !browserMatches(row.browser_hash, browserToken)) {
    throw new AppError(400, 'This sign-in has expired. Please start again.', 'bad_state');
  }
  return row;
}

export type Idp = { entra: EntraConfig; fetch: Fetcher; keys: KeyCache };

export function requireIdp(auth: AuthRuntime): Idp {
  if (!auth.entra || !auth.fetch || !auth.keys) {
    throw new AppError(404, 'Not found');
  }
  return { entra: auth.entra, fetch: auth.fetch, keys: auth.keys };
}

export type TokenResponse = { ok: boolean; body: Record<string, unknown> | null };

/** Posts a form to the tenant's token endpoint, adding the client id and secret. */
export async function postToTokenEndpoint(
  idp: Pick<Idp, 'entra' | 'fetch'>,
  form: Record<string, string>,
): Promise<TokenResponse> {
  const response = await idp.fetch(`${authority(idp.entra)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: idp.entra.clientId,
      client_secret: idp.entra.clientSecret,
      ...form,
    }).toString(),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { ok: response.ok, body };
}

/** Redeems an authorization code for the token response. */
export function redeemCode(
  idp: Idp,
  code: string,
  verifier: string,
  redirectPath = '/auth/callback',
): Promise<TokenResponse> {
  return postToTokenEndpoint(idp, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: `${idp.entra.publicOrigin}${redirectPath}`,
    code_verifier: verifier,
  });
}

async function exchangeCode(idp: Idp, code: string, verifier: string): Promise<string> {
  const { ok, body } = await redeemCode(idp, code, verifier);
  if (!ok || typeof body?.id_token !== 'string') {
    throw new AppError(400, 'Microsoft did not complete the sign-in', 'token_exchange_failed');
  }
  return body.id_token;
}

/** Upserts the user from verified claims through the audited `user.signIn` command; returns the user id. */
function recordSignIn(db: DatabaseSync, claims: IdTokenClaims, role: Role): string {
  if (!claims.email) {
    throw new AppError(400, 'Your Microsoft account has no email address', 'no_email');
  }
  const result = runCommand(db, SIGN_IN_ACTOR, {
    command: 'user.signIn',
    idempotencyKey: randomUUID(),
    input: {
      entraOid: claims.oid,
      email: claims.email,
      displayName: claims.name ?? claims.email,
      role,
    },
  }) as { id: string };
  return result.id;
}

export type CompletedLogin = { userId: string; returnTo: string };

/** The callback: state, code exchange, id_token checks, role mapping, user upsert. */
export async function completeLogin(
  db: DatabaseSync,
  auth: AuthRuntime,
  params: { state: string; code: string; browserToken: string | undefined },
): Promise<CompletedLogin> {
  const idp = requireIdp(auth);
  const login = consumeLogin(db, params.state, 'sign-in', params.browserToken);
  const idToken = await exchangeCode(idp, params.code, login.code_verifier);
  const { tenantId, clientId } = idp.entra;
  const claims = await verifyIdToken(idToken, idp.keys, { tenantId, clientId, nonce: login.nonce });
  const role = roleFromClaims(claims.roles);
  if (role === null) {
    throw new AppError(403, NO_ACCESS_MESSAGE, 'no_access');
  }
  const returnTo = login.return_to.startsWith(SILENT_RETURN_PREFIX)
    ? login.return_to.slice(SILENT_RETURN_PREFIX.length)
    : login.return_to;
  return { userId: recordSignIn(db, claims, role), returnTo };
}

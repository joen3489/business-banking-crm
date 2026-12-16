import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { requestIsHttps } from '../http/client-address.ts';
import type { AuthRuntime } from './actor.ts';
import { SESSION_COOKIE, hashToken, tokensMatch } from './sessions.ts';

export const LOGIN_COOKIE = 'crm_login';
export const LOGIN_COOKIE_SECONDS = 600;

/**
 * Cookies are `Secure` when the site's public origin is https, or when this request arrived over
 * https, directly or through a proxy that sets `X-Forwarded-Proto` (the hosted demo has no origin).
 */
export function cookiesAreSecure(auth: AuthRuntime, req: IncomingMessage): boolean {
  return auth.entra?.publicOrigin.startsWith('https:') === true || requestIsHttps(req);
}

/**
 * A Secure session cookie is named `__Host-crm_session`, which a browser accepts only from this
 * host, over https, with `Path=/` and no domain, so a sibling subdomain cannot plant one. Plain-http
 * local development keeps `crm_session`.
 */
export function sessionCookieName(auth: AuthRuntime, req: IncomingMessage): string {
  return cookiesAreSecure(auth, req) ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE;
}

export type CookieOptions = { path: string; maxAgeSeconds: number; secure: boolean };

export function cookieHeader(name: string, value: string, options: CookieOptions): string {
  const secure = options.secure ? '; Secure' : '';
  const attributes = `HttpOnly; SameSite=Lax; Path=${options.path}; Max-Age=${options.maxAgeSeconds}`;
  return `${name}=${value}; ${attributes}${secure}`;
}

export function newBrowserToken(): string {
  return randomBytes(32).toString('hex');
}

/** True when the cookie value is the one whose hash was stored with the login. */
export function browserMatches(
  storedHash: string | null,
  cookieValue: string | undefined,
): boolean {
  return Boolean(storedHash && cookieValue && tokensMatch(hashToken(cookieValue), storedHash));
}

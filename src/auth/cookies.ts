import { randomBytes } from 'node:crypto';
import type { AuthRuntime } from './actor.ts';
import { hashToken, tokensMatch } from './sessions.ts';

export const LOGIN_COOKIE = 'crm_login';
export const LOGIN_COOKIE_SECONDS = 600;

/** Cookies are `Secure` exactly when the site's public origin is https. */
export function cookiesAreSecure(auth: AuthRuntime): boolean {
  return auth.entra?.publicOrigin.startsWith('https:') === true;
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

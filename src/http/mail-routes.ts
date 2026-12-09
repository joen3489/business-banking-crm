import { randomUUID } from 'node:crypto';
import {
  LOGIN_COOKIE,
  LOGIN_COOKIE_SECONDS,
  cookieHeader,
  cookiesAreSecure,
} from '../auth/cookies.ts';
import { readCookie } from '../auth/sessions.ts';
import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import {
  CONSENT_COOKIE_PATH,
  beginConsent,
  completeConsent,
  outlookAvailable,
} from '../mail/consent.ts';
import { page, redirect } from './forms.ts';
import { adminOutlookPage, connectionFor, outlookPage } from './pages/mail.ts';
import type { Route, RouteContext } from './router.ts';

function consentCookie(context: RouteContext, value: string, maxAgeSeconds: number): string {
  const secure = cookiesAreSecure(context.auth);
  return cookieHeader(LOGIN_COOKIE, value, { path: CONSENT_COOKIE_PATH, maxAgeSeconds, secure });
}

function connectRoute(context: RouteContext) {
  const { url, browserToken } = beginConsent(context.db, context.auth, context.actor);
  const result = redirect(url);
  const cookie = consentCookie(context, browserToken, LOGIN_COOKIE_SECONDS);
  return { ...result, headers: { ...result.headers, 'Set-Cookie': cookie } };
}

async function callbackRoute(context: RouteContext) {
  const query = context.url.searchParams;
  const state = query.get('state');
  const code = query.get('code');
  if (query.has('error') || !state || !code) {
    throw new AppError(400, 'Microsoft did not complete the Outlook connection. Please try again.');
  }
  const browserToken = readCookie(context.req.headers.cookie, LOGIN_COOKIE);
  const clear = consentCookie(context, '', 0);
  await completeConsent(context.db, context.auth, context.actor, { state, code, browserToken });
  const result = redirect('/me/outlook');
  return { ...result, headers: { ...result.headers, 'Set-Cookie': clear } };
}

function disconnectRoute(context: RouteContext) {
  const connection = connectionFor(context.db, context.actor.id);
  if (!connection) {
    throw new AppError(404, 'Outlook connection not found');
  }
  runCommand(context.db, context.actor, {
    command: 'mail.disconnect',
    idempotencyKey: randomUUID(),
    input: { id: connection.id },
  });
  return redirect('/me/outlook');
}

export const mailRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/me/outlook',
    handler: (context) =>
      page(outlookPage(context.db, context.actor, outlookAvailable(context.auth))),
  },
  { method: 'POST', pattern: '/me/outlook/connect', access: 'writer', handler: connectRoute },
  { method: 'GET', pattern: '/me/outlook/callback', access: 'writer', handler: callbackRoute },
  { method: 'POST', pattern: '/me/outlook/disconnect', access: 'writer', handler: disconnectRoute },
  {
    method: 'GET',
    pattern: '/admin/outlook',
    access: 'admin',
    handler: (context) => page(adminOutlookPage(context.db)),
  },
];

import {
  checkDemoAccessCode,
  demoAccessCodeRequired,
  demoTicketValid,
  issueDemoTicket,
} from '../demo/hosted.ts';
import { recordSignInEvent } from '../auth/sign-in-audit.ts';
import { clientAddress } from './client-address.ts';
import {
  beginLogin,
  completeLogin,
  microsoftLogoutUrl,
  retryAfterSilent,
  safeReturnTo,
} from '../auth/entra.ts';
import {
  LOGIN_COOKIE,
  LOGIN_COOKIE_SECONDS,
  cookieHeader,
  cookiesAreSecure,
  sessionCookieName,
} from '../auth/cookies.ts';
import {
  SESSION_HOURS,
  createSession,
  deleteSession,
  hashToken,
  readCookie,
} from '../auth/sessions.ts';
import { demoPeople } from '../demo/runtime.ts';
import { adminRoutes } from './admin-routes.ts';
import { AppError } from '../errors.ts';
import { page, redirect } from './forms.ts';
import { demoSignInPage, refusalPage, signInPage } from './pages/sign-in.ts';
import { htmlResult } from './router.ts';
import { themeRoutes } from './theme.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';

const REFUSAL_CODES = ['no_access', 'account_disabled', 'email_in_use'];

function sessionCookie(context: RouteContext, value: string, maxAgeSeconds: number): string {
  const secure = cookiesAreSecure(context.auth, context.req);
  const name = sessionCookieName(context.auth, context.req);
  return cookieHeader(name, value, { path: '/', maxAgeSeconds, secure });
}

function previousSession(context: RouteContext): string | undefined {
  return readCookie(context.req.headers.cookie, sessionCookieName(context.auth, context.req));
}

function loginCookie(context: RouteContext, value: string, maxAgeSeconds: number): string {
  const secure = cookiesAreSecure(context.auth, context.req);
  return cookieHeader(LOGIN_COOKIE, value, { path: '/auth', maxAgeSeconds, secure });
}

function requireEntra(context: RouteContext) {
  if (!context.auth.entra) {
    throw new AppError(404, 'Not found');
  }
  return context.auth.entra;
}

function signInRoute(context: RouteContext): RouteResult {
  if (context.auth.mode === 'demo') {
    const notice = context.url.searchParams.get('code');
    const needsCode = demoAccessCodeRequired();
    // With a code set, the sample users are listed only once the code is accepted.
    const people = needsCode ? [] : demoPeople(context.db);
    return page(demoSignInPage(people, { needsCode, wrongCode: notice === 'wrong' }));
  }
  if (context.auth.mode === 'local' || !context.auth.entra) {
    return redirect('/');
  }
  const returnTo = safeReturnTo(context.url.searchParams.get('returnTo'));
  const signedOut = context.url.searchParams.get('signedOut') === '1';
  return page(signInPage(returnTo, microsoftLogoutUrl(context.auth.entra), signedOut));
}

function startRoute(context: RouteContext): RouteResult {
  const entra = requireEntra(context);
  const returnTo = safeReturnTo(context.url.searchParams.get('returnTo'));
  const silent = context.url.searchParams.get('silent') === '1';
  const client = clientAddress(context.req);
  return redirectToMicrosoft(context, beginLogin(context.db, entra, returnTo, { silent, client }));
}

function redirectToMicrosoft(
  context: RouteContext,
  begun: { url: string; browserToken: string },
): RouteResult {
  const { url, browserToken } = begun;
  const result = redirect(url);
  const cookie = loginCookie(context, browserToken, LOGIN_COOKIE_SECONDS);
  return { ...result, headers: { ...result.headers, 'Set-Cookie': cookie } };
}

function withCookies(result: RouteResult, cookies: string[]): RouteResult {
  return { ...result, headers: { ...result.headers, 'Set-Cookie': cookies } };
}

/** A silent sign-in that needs the person is started again once, with the Microsoft prompt. */
function silentRetry(context: RouteContext): RouteResult | null {
  const query = context.url.searchParams;
  const state = query.get('state');
  if (!state || !query.has('error') || !context.auth.entra) {
    return null;
  }
  const browserToken = readCookie(context.req.headers.cookie, LOGIN_COOKIE);
  const client = clientAddress(context.req);
  const failure = { state, error: query.get('error') ?? '', browserToken, client };
  const begun = retryAfterSilent(context.db, context.auth.entra, failure);
  return begun ? redirectToMicrosoft(context, begun) : null;
}

async function callbackRoute(context: RouteContext): Promise<RouteResult> {
  const query = context.url.searchParams;
  const state = query.get('state');
  const code = query.get('code');
  const retry = silentRetry(context);
  if (retry) {
    return retry;
  }
  if (query.has('error') || !state || !code) {
    throw new AppError(400, 'Microsoft sign-in was not completed. Please try again.');
  }
  const header = context.req.headers.cookie;
  const browserToken = readCookie(header, LOGIN_COOKIE);
  const clearLogin = loginCookie(context, '', 0);
  try {
    const client = clientAddress(context.req);
    const login = await completeLogin(context.db, context.auth, {
      state,
      code,
      browserToken,
      client,
    });
    const previous = previousSession(context);
    if (previous) {
      deleteSession(context.db, hashToken(previous));
    }
    const token = createSession(context.db, login.userId);
    const session = sessionCookie(context, token, SESSION_HOURS * 3600);
    return withCookies(redirect(login.returnTo), [session, clearLogin]);
  } catch (error) {
    if (error instanceof AppError && REFUSAL_CODES.includes(error.code ?? '')) {
      return withCookies(htmlResult(error.status, refusalPage(error.message)), [clearLogin]);
    }
    throw error;
  }
}

function signOutRoute(context: RouteContext): RouteResult {
  if (context.session?.tokenHash) {
    deleteSession(context.db, context.session.tokenHash);
    const client = clientAddress(context.req);
    recordSignInEvent(context.db, { event: 'signedOut', client }, context.actor);
  }
  const target =
    context.auth.mode === 'entra'
      ? '/sign-in?signedOut=1'
      : context.auth.mode === 'local'
        ? '/'
        : '/sign-in';
  const result = redirect(target);
  return withCookies(result, [sessionCookie(context, '', 0)]);
}

function tooManyCodes(seconds: number): RouteResult {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const body = demoSignInPage([], { needsCode: true, lockedMinutes: minutes });
  return { ...htmlResult(429, body), headers: { 'Retry-After': String(seconds) } };
}

/**
 * With an access code set: a wrong code is counted and audited (never its value); a locked-out
 * client is answered 429 without the code being compared; a right code without a chosen user
 * shows the picker, which carries a short-lived ticket in place of the code.
 */
function checkCode(context: RouteContext, form: URLSearchParams): RouteResult | null {
  if (!demoAccessCodeRequired() || demoTicketValid(form.get('ticket'))) {
    return null;
  }
  const client = clientAddress(context.req);
  const checked = checkDemoAccessCode(client, form.get('code'));
  if (checked === 'wrong') {
    recordSignInEvent(context.db, { event: 'demoCodeRefused', client });
    return redirect('/sign-in?code=wrong');
  }
  if (checked !== 'right') {
    return tooManyCodes(checked.locked);
  }
  if (form.get('user')) {
    return null;
  }
  const ticket = issueDemoTicket();
  return page(demoSignInPage(demoPeople(context.db), { needsCode: false, ticket }));
}

/** Demo mode: the picked sample user gets a real session, like any other sign-in. */
async function demoSignInRoute(context: RouteContext): Promise<RouteResult> {
  if (context.auth.mode !== 'demo') {
    throw new AppError(404, 'Not found');
  }
  const form = new URLSearchParams(await context.readBody());
  const answered = checkCode(context, form);
  if (answered) {
    return answered;
  }
  const chosen = form.get('user');
  const person = demoPeople(context.db).find((candidate) => candidate.id === chosen);
  if (!person) {
    throw new AppError(400, 'Choose one of the demo users');
  }
  const previous = previousSession(context);
  if (previous) {
    deleteSession(context.db, hashToken(previous));
  }
  const token = createSession(context.db, person.id);
  return withCookies(redirect('/'), [sessionCookie(context, token, SESSION_HOURS * 3600)]);
}

export const authRoutes: Route[] = [
  { method: 'POST', pattern: '/sign-in/demo', access: 'public', handler: demoSignInRoute },
  { method: 'GET', pattern: '/sign-in', access: 'public', handler: signInRoute },
  { method: 'GET', pattern: '/auth/start', access: 'public', handler: startRoute },
  { method: 'GET', pattern: '/auth/callback', access: 'public', handler: callbackRoute },
  { method: 'POST', pattern: '/sign-out', handler: signOutRoute },
  ...themeRoutes,
  ...adminRoutes,
];

import { beginLogin, completeLogin, microsoftLogoutUrl, safeReturnTo } from '../auth/entra.ts';
import { SESSION_COOKIE, SESSION_HOURS, createSession, deleteSession } from '../auth/sessions.ts';
import { adminRoutes } from './admin-routes.ts';
import { AppError } from '../errors.ts';
import { page, redirect } from './forms.ts';
import { refusalPage, signInPage } from './pages/sign-in.ts';
import { htmlResult } from './router.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';

const REFUSAL_CODES = ['no_access', 'account_disabled'];

function cookie(value: string, maxAgeSeconds: number): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

function requireEntra(context: RouteContext) {
  if (!context.auth.entra) {
    throw new AppError(404, 'Not found');
  }
  return context.auth.entra;
}

function signInRoute(context: RouteContext): RouteResult {
  if (context.auth.mode === 'local' || !context.auth.entra) {
    return redirect('/');
  }
  const returnTo = safeReturnTo(context.url.searchParams.get('returnTo'));
  return page(signInPage(returnTo, microsoftLogoutUrl(context.auth.entra)));
}

function startRoute(context: RouteContext): RouteResult {
  const entra = requireEntra(context);
  const returnTo = safeReturnTo(context.url.searchParams.get('returnTo'));
  return redirect(beginLogin(context.db, entra, returnTo));
}

async function callbackRoute(context: RouteContext): Promise<RouteResult> {
  const query = context.url.searchParams;
  const state = query.get('state');
  const code = query.get('code');
  if (query.has('error') || !state || !code) {
    throw new AppError(400, 'Microsoft sign-in was not completed. Please try again.');
  }
  try {
    const login = await completeLogin(context.db, context.auth, { state, code });
    const token = createSession(context.db, login.userId);
    const result = redirect(login.returnTo);
    return {
      ...result,
      headers: { ...result.headers, 'Set-Cookie': cookie(token, SESSION_HOURS * 3600) },
    };
  } catch (error) {
    if (error instanceof AppError && REFUSAL_CODES.includes(error.code ?? '')) {
      return htmlResult(error.status, refusalPage(error.message));
    }
    throw error;
  }
}

function signOutRoute(context: RouteContext): RouteResult {
  if (context.session?.tokenHash) {
    deleteSession(context.db, context.session.tokenHash);
  }
  const target = context.auth.mode === 'local' ? '/' : '/sign-in';
  const result = redirect(target);
  return { ...result, headers: { ...result.headers, 'Set-Cookie': cookie('', 0) } };
}

export const authRoutes: Route[] = [
  { method: 'GET', pattern: '/sign-in', access: 'public', handler: signInRoute },
  { method: 'GET', pattern: '/auth/start', access: 'public', handler: startRoute },
  { method: 'GET', pattern: '/auth/callback', access: 'public', handler: callbackRoute },
  { method: 'POST', pattern: '/sign-out', handler: signOutRoute },
  ...adminRoutes,
];

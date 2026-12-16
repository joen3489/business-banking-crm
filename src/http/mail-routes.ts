import { randomUUID } from 'node:crypto';
import {
  LOGIN_COOKIE,
  LOGIN_COOKIE_SECONDS,
  cookieHeader,
  cookiesAreSecure,
} from '../auth/cookies.ts';
import { readCookie } from '../auth/sessions.ts';
import { runCommand } from '../commands/index.ts';
import { connectDemoOutlook, demoSyncDeps } from '../demo/runtime.ts';
import { AppError } from '../errors.ts';
import {
  CONSENT_COOKIE_PATH,
  beginConsent,
  calendarEnabled,
  filesEnabled,
  completeConsent,
  outlookAvailable,
} from '../mail/consent.ts';
import { syncConnection } from '../mail/sync-runner.ts';
import type { SyncDeps } from '../mail/sync-runner.ts';
import { page, redirect, runForm } from './forms.ts';
import { syncNotice } from './pages/mail-sync.ts';
import { UNLOGGED_NOTICES } from './pages/mail-unlogged.ts';
import { adminOutlookPage, connectionFor, outlookPage } from './pages/mail.ts';
import type { Route, RouteContext } from './router.ts';

function consentCookie(context: RouteContext, value: string, maxAgeSeconds: number): string {
  const secure = cookiesAreSecure(context.auth, context.req);
  return cookieHeader(LOGIN_COOKIE, value, { path: CONSENT_COOKIE_PATH, maxAgeSeconds, secure });
}

async function connectRoute(context: RouteContext) {
  if (context.auth.mode === 'demo') {
    await connectDemoOutlook(context.db, context.auth, context.actor);
    return redirect('/me/outlook');
  }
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

/** What reading Outlook needs in this mode; null when Outlook is not set up. */
export function syncDepsOf(context: RouteContext): SyncDeps | null {
  const { entra, fetch, mailKey } = context.auth;
  if (!fetch || !mailKey || (!entra && context.auth.mode !== 'demo')) {
    return null;
  }
  return entra
    ? { entra, fetch, mailKey, staffDomains: context.auth.staffDomains ?? [] }
    : demoSyncDeps(context.auth);
}

/** Runs a sync for the signed-in user's own connection only, then returns to the page. */
async function syncRoute(context: RouteContext) {
  const connection = connectionFor(context.db, context.actor.id);
  const deps = syncDepsOf(context);
  if (!connection || !deps) {
    throw new AppError(404, 'Outlook connection not found');
  }
  const outcome = await syncConnection(context.db, connection.id, deps);
  return redirect(`/me/outlook?sync=${outcome}`);
}

async function addExclusionRoute(context: RouteContext) {
  await runForm(context, 'mailExclusion.add', { value: 'text' });
  return redirect('/me/outlook');
}

async function removeExclusionRoute(context: RouteContext) {
  await runForm(context, 'mailExclusion.remove', {}, { id: context.params.id });
  return redirect('/me/outlook');
}

export const mailRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/me/outlook',
    handler: (context) => {
      const mine = connectionFor(context.db, context.actor.id);
      const notice =
        syncNotice(context.url.searchParams.get('sync') ?? '', mine?.paused_reason ?? null) ??
        UNLOGGED_NOTICES[context.url.searchParams.get('notice') ?? ''];
      return page(
        outlookPage(
          context.db,
          context.actor,
          outlookAvailable(context.auth),
          notice,
          calendarEnabled(context.auth),
          filesEnabled(context.auth),
        ),
      );
    },
  },
  { method: 'POST', pattern: '/me/outlook/sync', access: 'writer', handler: syncRoute },
  {
    method: 'POST',
    pattern: '/me/outlook/exclusions',
    access: 'writer',
    handler: addExclusionRoute,
  },
  {
    method: 'POST',
    pattern: '/me/outlook/exclusions/:id/remove',
    access: 'writer',
    handler: removeExclusionRoute,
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

import { logError } from '../ops/log-error.ts';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { withScope } from './form-state.ts';
import type { FormState } from './form-state.ts';
import { matchRoute, roleMayAccess } from './router.ts';
import type { RouteContext, RouteResult } from './router.ts';

type Routes = Parameters<typeof matchRoute>[0];

function pageTarget(routes: Routes, raw: string | null, role: Actor['role']) {
  if (!raw?.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    return undefined;
  }
  const url = new URL(raw, 'http://localhost');
  const match = matchRoute(routes, 'GET', url.pathname);
  if (!match || match === 'method-not-allowed' || !roleMayAccess(match.route.access, role)) {
    return undefined;
  }
  return { match, url };
}

type Target = NonNullable<ReturnType<typeof pageTarget>>;

/** The page's HTML with the failed form's state, or undefined when it cannot be shown. */
async function renderPage(context: RouteContext, target: Target, state: FormState) {
  const { match, url } = target;
  const run = () => match.route.handler({ ...context, params: match.params, url });
  try {
    const result = await withScope(`${url.pathname}${url.search}`, state, run);
    const isHtml = result.type?.startsWith('text/html') && result.body && result.status === 200;
    return isHtml ? result : undefined;
  } catch (inner) {
    if (!(inner instanceof AppError)) {
      logError('Form failed', inner);
    }
    return undefined;
  }
}

/**
 * A form POST that failed with 400 or 409 answers with the page the form lives on, so the user keeps what
 * they typed. Anything else, and any failure while re-rendering, throws the original error.
 */
export async function rerenderForm(
  error: unknown,
  context: RouteContext,
  routes: Routes,
): Promise<RouteResult> {
  if (
    !context.session ||
    !(error instanceof AppError) ||
    (error.status !== 400 && error.status !== 409)
  ) {
    throw error;
  }
  const values = new URLSearchParams(await context.readBody());
  const target = pageTarget(routes, values.get('_page'), context.actor.role);
  const formId = values.get('_form');
  if (!target || !formId) {
    throw error;
  }
  const state: FormState = {
    formId,
    values,
    message: error.message,
    issues: error.issues ?? [],
    stale: error.code === 'stale_version',
    existing: error.existing,
    labels: new Map(),
  };
  const result = await renderPage(context, target, state);
  if (!result) {
    throw error;
  }
  return { status: error.status, type: result.type, body: result.body };
}

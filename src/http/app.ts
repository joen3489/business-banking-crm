import { logError } from '../ops/log-error.ts';
import { logRecordView } from '../domain/record-views.ts';
import { recentsFor } from './recents.ts';
import { clearNoticesOnView } from './notices.ts';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { ANONYMOUS_ACTOR, LOCAL_CSRF_TOKEN, localActor } from '../auth/actor.ts';
import type { AuthMode, AuthRuntime, EntraConfig } from '../auth/actor.ts';
import type { ConceptConfig } from '../intake/concept-signature.ts';
import type { EnrichmentRuntime } from '../enrichment/config.ts';
import { useEnrichment } from '../enrichment/config.ts';
import type { TableauRuntime } from '../tableau/runner.ts';
import { useTableauLinks } from '../tableau/links.ts';
import { createKeyCache } from '../auth/jwks.ts';
import type { Fetcher } from '../auth/jwks.ts';
import { findSession, readCookie, tokensMatch } from '../auth/sessions.ts';
import { sessionCookieName } from '../auth/cookies.ts';
import type { CurrentSession } from '../auth/sessions.ts';
import { demoRuntime } from '../demo/runtime.ts';
import { AppError } from '../errors.ts';
import { allowDemoHosts } from '../microsoft/trusted-urls.ts';
import { setDemoBanner } from './html.ts';
import { configuredToday } from '../dates.ts';
import { assertCsrf, fillPage } from './csrf.ts';
import { navCounts } from './nav.ts';
import { rerenderForm } from './form-errors.ts';
import { gateExport, withCsvPolicyFor } from './export-log.ts';
import { phoneAgent, withScope } from './form-state.ts';
import { redirect } from './forms.ts';
import { errorPage, forbiddenPage } from './pages.ts';
import { routes } from './routes.ts';
import { themeFor } from './theme.ts';
import { compileRoutes, htmlResult, matchRoute, roleMayAccess } from './router.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';
import { SECURITY_HEADERS, assertSameOrigin, readLimitedBody, requestLogLine } from './security.ts';
import { encodeBody } from './static-assets.ts';
import { useChoiceDatabase } from '../domain/choices.ts';

const compiled = compileRoutes(routes);
const LOCAL_SESSION: CurrentSession = {
  actor: localActor(),
  csrfToken: LOCAL_CSRF_TOKEN,
  tokenHash: null,
};

export type AppOptions = {
  /** Microsoft Entra ID sign-in; required in entra mode. */
  entra?: EntraConfig;
  /** The HTTP client for Microsoft; tests inject a fake identity provider. */
  fetch?: Fetcher;
  /** The key that seals mailbox refresh tokens; without it the Outlook connection is unavailable. */
  mailKey?: Buffer | null;
  /** The credit union's own email domains, which mail sync never matches to contacts. */
  staffDomains?: string[];
  /** The concept intake's secrets and https origin; absent means the endpoint answers 503. */
  concept?: ConceptConfig;
  /** Tableau's settings and fetch; the demo supplies its own fake. */
  tableau?: TableauRuntime;
  /** The enrichment providers; the demo supplies its own fakes. */
  enrichment?: EnrichmentRuntime;
  /** Receives one JSON line per request; absent in tests, `console.log` in the server. */
  log?: (line: string) => void;
};

function toErrorResult(error: unknown, path: string): RouteResult {
  const status = error instanceof AppError ? error.status : 500;
  if (status === 500) {
    logError('Request failed', error);
  }
  const message = error instanceof AppError ? error.message : 'Internal server error';
  if (isApiPath(path)) {
    return { status, type: 'application/json', body: JSON.stringify({ error: message }) };
  }
  return htmlResult(status, errorPage(status, message, path));
}

async function resolveSession(
  db: DatabaseSync,
  auth: AuthRuntime,
  req: IncomingMessage,
): Promise<CurrentSession | null> {
  if (auth.mode === 'local') {
    return LOCAL_SESSION;
  }
  return findSession(db, readCookie(req.headers.cookie, sessionCookieName(auth, req)));
}

function isApiPath(path: string): boolean {
  return path.startsWith('/api/');
}

function findRoute(url: URL, method: string) {
  const match = matchRoute(compiled, method, url.pathname);
  if (match === undefined) {
    throw new AppError(404, 'Not found');
  }
  if (match === 'method-not-allowed') {
    throw new AppError(405, 'Method not allowed');
  }
  return match;
}

async function checkPost(
  req: IncomingMessage,
  url: URL,
  session: CurrentSession,
  readBody: () => Promise<string>,
  raw: boolean,
  expectedOrigin: string | undefined,
): Promise<void> {
  assertSameOrigin(req, expectedOrigin);
  if (!raw) {
    await assertCsrf(session, req, isApiPath(url.pathname), readBody);
  }
}

type PostRequest = {
  req: IncomingMessage;
  url: URL;
  session: CurrentSession | null;
  readBody: () => Promise<string>;
  expectedOrigin: string | undefined;
};

/**
 * Origin and CSRF checks for a POST. A webhook and a bearer route are exempt: they carry neither,
 * and verify their sender or token.
 */
async function guardPost(route: Route, post: PostRequest): Promise<void> {
  if (route.webhook || route.bearer) {
    return;
  }
  const { req, url, session, readBody, expectedOrigin } = post;
  await (session
    ? checkPost(req, url, session, readBody, route.raw === true, expectedOrigin)
    : assertSameOrigin(req, expectedOrigin));
}

/** Form POSTs that fail with 400 or 409 re-render their page; everything else answers as the route does. */
function runRoute(route: Route, context: RouteContext): Promise<RouteResult> {
  const { url } = context;
  if (route.method !== 'POST' || isApiPath(url.pathname)) {
    const scoped = async () => {
      const result = gateExport(route, context, await route.handler(context));
      if (route.method === 'GET' && result.status === 200) {
        logRecordView(context.db, context.actor, route.pattern, context.params.id ?? '');
        clearNoticesOnView(context.db, context.actor, route.pattern, context.params.id ?? '');
      }
      return result;
    };
    const phone = phoneAgent(context.req.headers['user-agent']);
    return Promise.resolve(withScope(`${url.pathname}${url.search}`, undefined, scoped, phone));
  }
  return Promise.resolve(route.handler(context)).catch((error: unknown) =>
    rerenderForm(error, context, compiled).catch((failure: unknown) => {
      throw failure === error && error instanceof Error && error.cause instanceof AppError
        ? error.cause
        : failure;
    }),
  );
}

/** What a signed-out request gets for anything but a public route, so unknown paths are not discoverable. */
function signInRequired(url: URL, auth: AuthRuntime, method: string): RouteResult {
  if (isApiPath(url.pathname)) {
    throw new AppError(401, 'Sign in required');
  }
  if (auth.mode === 'entra' && method === 'GET') {
    // Straight to Microsoft, silently first; the callback retries once with a visible prompt.
    const returnTo = encodeURIComponent(`${url.pathname}${url.search}`);
    return redirect(`/auth/start?silent=1&returnTo=${returnTo}`);
  }
  return redirect('/sign-in');
}

/** Runs before any handler: sign-in redirect, 401 for the API, or 403 for the wrong role. */
function accessDenial(
  route: Route,
  session: CurrentSession | null,
  request: { url: URL; auth: AuthRuntime; method: string },
): RouteResult | null {
  const { url } = request;
  if (!session) {
    return route.access === 'public' ? null : signInRequired(url, request.auth, request.method);
  }
  if (roleMayAccess(route.access, session.actor.role)) {
    return null;
  }
  const body = JSON.stringify({ error: 'Not allowed for your role' });
  return isApiPath(url.pathname)
    ? { status: 403, type: 'application/json', body }
    : htmlResult(403, forbiddenPage(route.access ?? 'staff'));
}

/** For raw routes, which read the `_csrf` field themselves once the body is in. */
function csrfVerifier(session: CurrentSession | null) {
  return (supplied: string | null | undefined): void => {
    if (!session || !supplied || !tokensMatch(supplied, session.csrfToken)) {
      throw new AppError(403, 'Invalid CSRF token');
    }
  };
}

const FORM_SECRETS = ['_csrf', 'idempotencyKey'];

/** A picker's Find button submits its whole form by GET; drop the form token and key from the address so they never sit in browser history. */
function withoutFormSecrets(url: URL, method: string): string | null {
  if (method !== 'GET' || !FORM_SECRETS.some((name) => url.searchParams.has(name))) {
    return null;
  }
  const query = new URLSearchParams(url.search);
  for (const name of FORM_SECRETS) {
    query.delete(name);
  }
  const search = query.toString();
  return search ? `${url.pathname}?${search}` : url.pathname;
}

async function handle(
  db: DatabaseSync,
  auth: AuthRuntime,
  req: IncomingMessage,
  session: CurrentSession | null,
  trace: { route: string },
): Promise<RouteResult> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method ?? 'GET';
  let match: ReturnType<typeof findRoute>;
  try {
    match = findRoute(url, method);
  } catch (error) {
    if (session) {
      throw error;
    }
    return signInRequired(url, auth, method);
  }
  trace.route = match.route.pattern;
  const denial = accessDenial(match.route, session, { url, auth, method });
  if (denial) {
    return denial;
  }
  let body: Promise<string> | undefined;
  const readBody = () => (body ??= readLimitedBody(req));
  if (method === 'POST') {
    const expectedOrigin = auth.entra?.publicOrigin;
    await guardPost(match.route, { req, url, session, readBody, expectedOrigin });
  }
  const actor = session?.actor ?? ANONYMOUS_ACTOR;
  const verifyCsrf = csrfVerifier(session);
  const params = match.params;
  const context = { db, actor, auth, session, params, url, readBody, req, verifyCsrf };
  return withCsvPolicyFor(match.route, context, () => runRoute(match.route, context));
}

/** The topbar search box shows the query on the results page. */
function searchTextOf(path: string, query: string): string {
  return path === '/search' ? (new URLSearchParams(query).get('q') ?? '') : '';
}

async function dispatch(
  db: DatabaseSync,
  auth: AuthRuntime,
  req: IncomingMessage,
  trace: { route: string; session: CurrentSession | null },
): Promise<RouteResult> {
  let session: CurrentSession | null = null;
  let result: RouteResult;
  try {
    session = await resolveSession(db, auth, req);
    trace.session = session;
    const cleaned = withoutFormSecrets(
      new URL(req.url ?? '/', 'http://localhost'),
      req.method ?? 'GET',
    );
    result = cleaned ? redirect(cleaned) : await handle(db, auth, req, session, trace);
  } catch (error) {
    result = toErrorResult(error, req.url?.split('?')[0] ?? '/');
  }
  // Badge counts never stop a page: on a failure the sidebar shows no badges.
  const counts = () => {
    try {
      return session ? navCounts(db, session.actor, configuredToday()) : null;
    } catch {
      return null;
    }
  };
  const [path = '/', query = ''] = (req.url ?? '/').split('?');
  const theme = themeFor(db, session, req.headers.cookie);
  const recents = () => {
    try {
      return session ? recentsFor(db, session.actor) : { names: [], links: [] };
    } catch {
      return { names: [], links: [] };
    }
  };
  return fillPage(result, session, path, counts, searchTextOf(path, query), theme, recents);
}

async function send(
  req: IncomingMessage,
  res: ServerResponse,
  result: RouteResult,
  requestId: string,
): Promise<void> {
  const encoded = await encodeBody(req, result);
  const headers: Record<string, string | string[]> = {
    ...SECURITY_HEADERS,
    ...result.headers,
    ...encoded.headers,
    'X-Request-Id': requestId,
  };
  if (result.type) {
    headers['Content-Type'] = result.type;
  }
  if (result.status === 413) {
    headers.Connection = 'close';
    res.on('finish', () => req.destroy());
  }
  res.writeHead(result.status, headers);
  res.end(encoded.body);
}

/** The local actor needs a user row so records it owns satisfy their foreign keys. */
function ensureLocalUser(db: DatabaseSync): void {
  const actor = localActor();
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, display_name, role, status, created_at, updated_at)
     VALUES (?, 'local-admin@localhost', ?, 'admin', 'active', ?, ?)`,
  ).run(actor.id, actor.name, new Date().toISOString(), new Date().toISOString());
}

function buildRuntime(db: DatabaseSync, mode: AuthMode, options: AppOptions): AuthRuntime {
  if (mode === 'local') {
    ensureLocalUser(db);
    const { concept, tableau, enrichment } = options;
    return { mode, entra: null, concept, tableau, enrichment };
  }
  if (mode === 'demo') {
    const runtime = demoRuntime(db, options.fetch);
    return {
      ...runtime,
      tableau: options.tableau ?? runtime.tableau,
      enrichment: options.enrichment ?? runtime.enrichment,
    };
  }
  if (!options.entra) {
    throw new Error('entra mode needs an Entra config');
  }
  const fetcher = options.fetch ?? fetch;
  return {
    mode,
    entra: options.entra,
    fetch: fetcher,
    keys: createKeyCache(options.entra.tenantId, fetcher),
    mailKey: options.mailKey ?? undefined,
    staffDomains: options.staffDomains ?? [],
    concept: options.concept,
    tableau: options.tableau,
    enrichment: options.enrichment,
  };
}

export function createApp(db: DatabaseSync, mode: AuthMode, options: AppOptions = {}): http.Server {
  const auth = buildRuntime(db, mode, options);
  useTableauLinks(auth.tableau?.config ?? null);
  useEnrichment(auth.enrichment ?? null);
  useChoiceDatabase(db);
  setDemoBanner(mode === 'demo');
  allowDemoHosts(mode === 'demo');
  return http.createServer(async (req, res) => {
    const started = performance.now();
    const requestId = randomUUID();
    useChoiceDatabase(db);
    const trace: { route: string; session: CurrentSession | null } = {
      route: 'unmatched',
      session: null,
    };
    const result = await dispatch(db, auth, req, trace);
    await send(req, res, result, requestId);
    options.log?.(
      requestLogLine({
        requestId,
        method: req.method ?? 'GET',
        route: trace.route,
        status: result.status,
        ms: Math.round(performance.now() - started),
        userId: trace.session?.actor.id ?? null,
        role: trace.session?.actor.role ?? null,
      }),
    );
  });
}

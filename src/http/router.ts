import type { IncomingMessage } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor, AuthRuntime } from '../auth/actor.ts';
import type { CurrentSession } from '../auth/sessions.ts';
import { AppError } from '../errors.ts';
import type { SafeHtml } from './html.ts';

export type RouteContext = {
  db: DatabaseSync;
  actor: Actor;
  auth: AuthRuntime;
  session: CurrentSession | null;
  params: Record<string, string>;
  url: URL;
  readBody: () => Promise<string>;
  /** The request itself, for raw routes that read the stream. */
  req: IncomingMessage;
  /** Raw routes call this with the `_csrf` field once they have read the body. */
  verifyCsrf: (supplied: string | null | undefined) => void;
};

export type RouteResult = {
  status: number;
  type?: string;
  body?: string;
  /** Binary body; sent as is, and used instead of `body` when present. */
  bodyBytes?: Uint8Array;
  headers?: Record<string, string | string[]>;
  /** CSV downloads: the data rows sent, so the route layer can record the export. */
  rowCount?: number;
};

export function htmlResult(status: number, body: SafeHtml): RouteResult {
  return { status, type: 'text/html; charset=utf-8', body: body.toString() };
}

/**
 * `staff`: every signed-in role (analysts read everything). `writer`: admins, managers and bankers.
 * `manager`: admins and managers. `admin`: admins only.
 */
export type Access = 'public' | 'staff' | 'writer' | 'manager' | 'admin';

export const ALLOWED_ROLES: Record<Exclude<Access, 'public'>, Actor['role'][]> = {
  staff: ['admin', 'manager', 'banker', 'analyst'],
  writer: ['admin', 'manager', 'banker'],
  manager: ['admin', 'manager'],
  admin: ['admin'],
};

/** Whether a signed-in role may use a route with this access level. */
export function roleMayAccess(access: Access | undefined, role: Actor['role']): boolean {
  const level = access ?? 'staff';
  return level === 'public' || ALLOWED_ROLES[level].includes(role);
}

export type Route = {
  method: string;
  pattern: string;
  /** Who may call it. Every signed-in role (`staff`) when omitted. */
  access?: Access;
  /** Receives the request stream: no 64 KB body limit and no CSRF or form read before the handler. */
  raw?: true;
  /**
   * A machine-to-machine callback from an outside service (the concept intake). It carries no
   * session or CSRF token and no Origin header, so neither check applies; the handler must verify the
   * sender itself. Only a `public` raw route may set it.
   */
  webhook?: true;
  /**
   * Reached with a bearer token instead of a session (the agent connector). No session cookie means
   * no CSRF token, so neither the Origin nor the CSRF check applies; the handler authenticates the
   * token before anything else. Only the `public` route `/api/mcp` may set it.
   */
  bearer?: true;
  handler: (context: RouteContext) => RouteResult | Promise<RouteResult>;
};

type CompiledRoute = Route & { regex: RegExp; names: string[] };

export function compileRoutes(routes: Route[]): CompiledRoute[] {
  return routes.map((route) => {
    const names: string[] = [];
    const source = route.pattern.replace(/:(\w+)/g, (_match, name: string) => {
      names.push(name);
      return '([^/]+)';
    });
    return { ...route, regex: new RegExp(`^${source}$`), names };
  });
}

function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new AppError(400, 'Malformed percent-encoding in path');
  }
}

export type RouteMatch = { route: CompiledRoute; params: Record<string, string> };

export function matchRoute(
  routes: CompiledRoute[],
  method: string,
  pathname: string,
): RouteMatch | 'method-not-allowed' | undefined {
  let pathMatched = false;
  for (const route of routes) {
    const found = route.regex.exec(pathname);
    if (!found) {
      continue;
    }
    pathMatched = true;
    if (route.method === method) {
      const params: Record<string, string> = {};
      route.names.forEach((name, index) => {
        params[name] = decodeParam(found[index + 1] ?? '');
      });
      return { route, params };
    }
  }
  return pathMatched ? 'method-not-allowed' : undefined;
}

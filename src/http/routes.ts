import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import { authRoutes } from './auth-routes.ts';
import { page } from './forms.ts';
import { todayPage } from './pages/today.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';

function staticFile(name: string): string {
  return readFileSync(join(import.meta.dirname, 'static', name), 'utf8');
}

/** The stylesheet is kept in parts under 400 lines each and served as one file, in this order. */
const STYLESHEET = ['tokens.css', 'base.css', 'components.css', 'pages.css']
  .map(staticFile)
  .join('\n');

export function json(status: number, value: unknown): RouteResult {
  return { status, type: 'application/json', body: JSON.stringify(value) };
}

async function apiCommand(context: RouteContext): Promise<RouteResult> {
  const text = await context.readBody();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError(400, 'Body must be JSON');
  }
  const result = runCommand(context.db, context.actor, parsed);
  return json(200, { result });
}

const coreRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/healthz',
    access: 'public',
    handler: () => json(200, { status: 'ok' }),
  },
  {
    method: 'GET',
    pattern: '/static/styles.css',
    access: 'public',
    handler: () => ({ status: 200, type: 'text/css; charset=utf-8', body: STYLESHEET }),
  },
  { method: 'POST', pattern: '/api/commands', handler: apiCommand },
  { method: 'GET', pattern: '/', handler: (context) => page(todayPage(context.actor)) },
];

/** Every module's routes; each module exports its own array and is spread in here. */
export const routes: Route[] = [...coreRoutes, ...authRoutes];

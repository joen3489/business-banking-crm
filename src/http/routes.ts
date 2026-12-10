import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../commands/index.ts';
import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { page } from './forms.ts';
import { todayPage } from './pages/today.ts';
import { directoryRoutes } from './directory-routes.ts';
import { membershipRoutes } from './membership-routes.ts';
import { searchRoutes } from './search-routes.ts';
import { pipelineRoutes } from './pipeline-routes.ts';
import { dealRoutes } from './deal-routes.ts';
import { boardRoutes } from './board-routes.ts';
import { referralRoutes } from './referral-routes.ts';
import { activityRoutes } from './activity-routes.ts';
import { taskRoutes } from './task-routes.ts';
import { loanRoutes } from './loan-routes.ts';
import { keyDateRoutes } from './key-date-routes.ts';
import { mailRoutes } from './mail-routes.ts';
import { conceptRoutes } from './concept-routes.ts';
import { reportRoutes } from './report-routes.ts';
import { importRoutes } from './import-routes.ts';
import { authRoutes } from './auth-routes.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';

function staticFile(name: string): string {
  return readFileSync(join(import.meta.dirname, 'static', name), 'utf8');
}

/** The stylesheet is kept in parts under 400 lines each and served as one file, in this order. */
const STYLESHEET = [
  'tokens.css',
  'base.css',
  'shell.css',
  'components.css',
  'forms.css',
  'pages.css',
  'directory.css',
  'deals.css',
  'activity.css',
  'reports.css',
  'mail.css',
]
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
  {
    method: 'GET',
    pattern: '/',
    handler: (context) => page(todayPage(context.db, context.actor, configuredToday())),
  },
];

/** Every module's routes; each module exports its own array and is spread in here. */
export const routes: Route[] = [
  ...coreRoutes,
  ...directoryRoutes,
  ...membershipRoutes,
  ...searchRoutes,
  ...pipelineRoutes,
  ...dealRoutes,
  ...boardRoutes,
  ...referralRoutes,
  ...activityRoutes,
  ...taskRoutes,
  ...loanRoutes,
  ...keyDateRoutes,
  ...mailRoutes,
  ...conceptRoutes,
  ...reportRoutes,
  ...importRoutes,
  ...authRoutes,
];

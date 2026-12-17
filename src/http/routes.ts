import { settingsRoutes } from './settings-routes.ts';
import { isInternalCommand, runCommand } from '../commands/index.ts';
import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { healthReport } from '../ops/health.ts';
import { isInternalCheck } from './client-address.ts';
import { page } from './forms.ts';
import { todayPage } from './pages/today.ts';
import { todayViewOf } from './pages/today-scope.ts';
import { directoryRoutes } from './directory-routes.ts';
import { relatedRoutes } from './related-routes.ts';
import { coverageRoutes } from './coverage-routes.ts';
import { mergeRoutes } from './merge-routes.ts';
import { bulkOwnerRoutes } from './bulk-owner-routes.ts';
import { membershipRoutes } from './membership-routes.ts';
import { searchRoutes } from './search-routes.ts';
import { meetingRoutes } from './meeting-routes.ts';
import { savedViewRoutes } from './saved-view-routes.ts';
import { pipelineRoutes } from './pipeline-routes.ts';
import { productRoutes } from './product-routes.ts';
import { myPipelineRoutes } from './my-pipeline-routes.ts';
import { dealRoutes } from './deal-routes.ts';
import { boardRoutes } from './board-routes.ts';
import { referralRoutes } from './referral-routes.ts';
import { activityRoutes } from './activity-routes.ts';
import { afterMeetingRoutes } from './after-meeting-routes.ts';
import { taskRoutes } from './task-routes.ts';
import { loanRoutes } from './loan-routes.ts';
import { concentrationRoutes } from './concentration-routes.ts';
import { keyDateRoutes } from './key-date-routes.ts';
import { mailRoutes } from './mail-routes.ts';
import { mailUnloggedRoutes } from './mail-unlogged-routes.ts';
import { digestRoutes } from './digest-routes.ts';
import { conceptRoutes } from './concept-routes.ts';
import { reportRoutes } from './report-routes.ts';
import { importRoutes } from './import-routes.ts';
import { authRoutes } from './auth-routes.ts';
import { filesRoutes } from './files-routes.ts';
import { prospectingRoutes } from './prospecting-routes.ts';
import { emailRoutes } from './email-routes.ts';
import { emailTemplateRoutes } from './email-template-routes.ts';
import { callTemplateRoutes } from './call-template-routes.ts';
import { sequenceRoutes } from './sequence-routes.ts';
import { vendorRoutes } from './vendor-routes.ts';
import { unitRoutes } from './unit-routes.ts';
import { relationshipRoutes } from './relationship-routes.ts';
import { goalRoutes } from './goal-routes.ts';
import { auditRoutes } from './audit-routes.ts';
import { cardRoutes } from './card-routes.ts';
import { eventRoutes } from './event-routes.ts';
import { enrichmentRoutes } from './enrichment-routes.ts';
import { prepRoutes } from './prep-routes.ts';
import { reviewRoutes } from './review-routes.ts';
import { dashboardRoutes } from './dashboard-routes.ts';
import { tableauRoutes } from './tableau-routes.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';
import { pwaRoutes } from './pwa.ts';
import { favoriteRoutes } from './favorite-routes.ts';
import { referralOutRoutes } from './referral-out-routes.ts';
import { dealRequestRoutes } from './deal-request-routes.ts';
import { hashedStylesheet, isStylesheetFile, plainStylesheet } from './static-assets.ts';

export function json(status: number, value: unknown): RouteResult {
  return { status, type: 'application/json', body: JSON.stringify(value) };
}

/**
 * 200 when the database answers and every migration has run, 503 otherwise. The public answer is
 * `{ ok }` only; the full report (migrations, last mail sync, version) goes to a check made on the
 * server itself: a loopback connection that came through no proxy.
 */
function healthResult(context: RouteContext): RouteResult {
  const report = healthReport(context.db);
  const status = report.ok ? 200 : 503;
  return json(status, isInternalCheck(context.req) ? report : { ok: report.ok });
}

async function apiCommand(context: RouteContext): Promise<RouteResult> {
  const text = await context.readBody();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError(400, 'Body must be JSON');
  }
  if (isInternalCommand(parsed)) {
    throw new AppError(403, 'This command is run by the server, not through the API');
  }
  const result = runCommand(context.db, context.actor, parsed);
  return json(200, { result });
}

const coreRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/healthz',
    access: 'public',
    handler: healthResult,
  },
  {
    method: 'GET',
    pattern: '/static/styles.css',
    access: 'public',
    handler: () => plainStylesheet(),
  },
  {
    method: 'GET',
    pattern: '/static/:file',
    access: 'public',
    handler: (context) => {
      if (!isStylesheetFile(context.params.file ?? '')) {
        throw new AppError(404, 'Not found');
      }
      return hashedStylesheet();
    },
  },
  { method: 'POST', pattern: '/api/commands', handler: apiCommand },
  {
    method: 'GET',
    pattern: '/',
    handler: (context) =>
      page(
        todayPage(
          context.db,
          context.actor,
          configuredToday(),
          context.url.searchParams.get('done'),
          todayViewOf(context),
        ),
      ),
  },
];

/** Every module's routes; each module exports its own array and is spread in here. */
export const routes: Route[] = [
  ...coreRoutes,
  ...pwaRoutes,
  ...mergeRoutes,
  ...directoryRoutes,
  ...relatedRoutes,
  ...coverageRoutes,
  ...bulkOwnerRoutes,
  ...membershipRoutes,
  ...searchRoutes,
  ...favoriteRoutes,
  ...meetingRoutes,
  ...savedViewRoutes,
  ...settingsRoutes,
  ...pipelineRoutes,
  ...productRoutes,
  ...myPipelineRoutes,
  ...dealRoutes,
  ...dealRequestRoutes,
  ...referralOutRoutes,
  ...boardRoutes,
  ...referralRoutes,
  ...activityRoutes,
  ...afterMeetingRoutes,
  ...taskRoutes,
  ...loanRoutes,
  ...concentrationRoutes,
  ...keyDateRoutes,
  ...mailRoutes,
  ...mailUnloggedRoutes,
  ...digestRoutes,
  ...conceptRoutes,
  ...reportRoutes,
  ...importRoutes,
  ...prospectingRoutes,
  ...authRoutes,
  ...filesRoutes,
  ...emailRoutes,
  ...emailTemplateRoutes,
  ...callTemplateRoutes,
  ...sequenceRoutes,
  ...vendorRoutes,
  ...unitRoutes,
  ...relationshipRoutes,
  ...goalRoutes,
  ...auditRoutes,
  ...cardRoutes,
  ...eventRoutes,
  ...tableauRoutes,
  ...enrichmentRoutes,
  ...prepRoutes,
  ...reviewRoutes,
  ...dashboardRoutes,
];

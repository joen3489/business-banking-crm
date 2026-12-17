import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { readForm, redirect, runForm } from './forms.ts';
import { REQUESTS_PATH } from './pages/deal-requests-panel.ts';
import { dealPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

const back = (dealId: string, saved: string) =>
  redirect(`${dealPath(dealId)}?saved=${saved}#sec-requests`);

async function addRequests(context: RouteContext) {
  const dealId = context.params.id ?? '';
  const form = await readForm(context);
  const labels = form
    .getAll('labels')
    .map((label) => label.trim())
    .filter(Boolean);
  await runForm(context, 'dealRequest.add', { requestedOn: 'text' }, { dealId, labels });
  return back(dealId, 'requested');
}

/** The request must belong to this deal, and the deal be in sight; anything else is a 404. */
function requireOwnRequest(context: RouteContext): string {
  const sight = sightOf(context.db, context.actor);
  const row = context.db
    .prepare(
      `SELECT r.id FROM deal_requests r
       WHERE r.id = ? AND r.deal_id = ? AND ${visibleSql(sight, 'deal_requests', 'r')}`,
    )
    .get(context.params.child ?? '', context.params.id ?? '') as { id: string } | undefined;
  if (!row) {
    throw new AppError(404, 'Document request not found');
  }
  return row.id;
}

function requestAction(verb: string, command: string, saved: string, spec = {}): Route {
  return {
    method: 'POST',
    pattern: `/deals/:id${REQUESTS_PATH}/:child/${verb}`,
    access: 'writer',
    handler: async (context) => {
      const id = requireOwnRequest(context);
      await runForm(context, command, spec, { id });
      return back(context.params.id ?? '', saved);
    },
  };
}

/** The document request list on a deal page. */
export const dealRequestRoutes: Route[] = [
  { method: 'POST', pattern: `/deals/:id${REQUESTS_PATH}`, access: 'writer', handler: addRequests },
  requestAction('receive', 'dealRequest.receive', 'request-received', { receivedOn: 'text' }),
  requestAction('waive', 'dealRequest.waive', 'request-waived'),
  requestAction('reopen', 'dealRequest.reopen', 'request-reopened'),
  requestAction('remove', 'dealRequest.remove', 'request-removed'),
];

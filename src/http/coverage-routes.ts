import { AppError } from '../errors.ts';
import { page, redirect, runForm } from './forms.ts';
import { TIERS_PATH, relationshipTiersPage } from './pages/relationship-tiers-admin.ts';
import { TEAM_PATH } from './pages/company-team-card.ts';
import { companyPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

const back = (id: string, saved: string) => redirect(`${companyPath(id)}?saved=${saved}`);

async function addMember(context: RouteContext) {
  const id = context.params.id ?? '';
  await runForm(
    context,
    'companyTeam.add',
    { userId: 'text', role: 'text', sinceOn: 'text' },
    { companyId: id },
  );
  return back(id, 'team');
}

/** The member row must belong to this company; any other row is a 404. */
async function removeMember(context: RouteContext) {
  const id = context.params.id ?? '';
  const row = context.db
    .prepare('SELECT id FROM company_team WHERE id = ? AND company_id = ?')
    .get(context.params.child ?? '', id) as { id: string } | undefined;
  if (!row) {
    throw new AppError(404, 'Team member not found');
  }
  await runForm(context, 'companyTeam.remove', {}, { id: row.id });
  return back(id, 'teamremoved');
}

async function saveCadence(context: RouteContext) {
  await runForm(context, 'relationshipTier.setCadence', { tier: 'text', cadenceDays: 'int' });
  return redirect(`${TIERS_PATH}?saved=tiers`);
}

async function mapHolding(context: RouteContext) {
  const feedId = context.params.id ?? '';
  await runForm(context, 'holdingColumn.map', { columnKey: 'text', family: 'text' }, { feedId });
  return redirect(`/admin/tableau/feeds/${encodeURIComponent(feedId)}?saved=holdings`);
}

/** The relationship team on a company, the tier cadences and the holding mappings in Settings. */
export const coverageRoutes: Route[] = [
  {
    method: 'GET',
    pattern: TIERS_PATH,
    access: 'admin',
    handler: (context) => page(relationshipTiersPage(context.db)),
  },
  { method: 'POST', pattern: TIERS_PATH, access: 'admin', handler: saveCadence },
  {
    method: 'POST',
    pattern: '/admin/tableau/feeds/:id/holdings',
    access: 'admin',
    handler: mapHolding,
  },
  { method: 'POST', pattern: `/companies/:id${TEAM_PATH}`, access: 'writer', handler: addMember },
  {
    method: 'POST',
    pattern: `/companies/:id${TEAM_PATH}/:child/remove`,
    access: 'writer',
    handler: removeMember,
  },
];

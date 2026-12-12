import { AppError } from '../errors.ts';
import { page, redirect, runForm } from './forms.ts';
import { memberRecordPage } from './pages/member-record.ts';
import { membersCsv, membersPage } from './pages/members.ts';
import { companyPath, contactPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

const post = (pattern: string, handler: Route['handler']): Route => ({
  method: 'POST',
  pattern,
  access: 'writer',
  handler,
});

const OPEN_SPEC = { memberNumber: 'text', openedOn: 'text', branchId: 'text' } as const;

function openFor(key: 'companyId' | 'contactId', path: (id: string) => string) {
  return async (context: RouteContext) => {
    const id = context.params.id ?? '';
    await runForm(context, 'membership.open', OPEN_SPEC, { [key]: id });
    return redirect(path(id));
  };
}

function holderPath(context: RouteContext): string {
  const row = context.db
    .prepare('SELECT company_id, contact_id FROM memberships WHERE id = ? AND archived_at IS NULL')
    .get(context.params.id ?? '') as
    { company_id: string | null; contact_id: string | null } | undefined;
  if (!row) {
    throw new AppError(404, 'Membership not found');
  }
  return row.company_id ? companyPath(row.company_id) : contactPath(row.contact_id ?? '');
}

function changeMembership(command: string, spec: Record<string, 'text'>, access: Route['access']) {
  return {
    method: 'POST',
    pattern: `/members/:id/${command.split('.')[1]}`,
    access,
    handler: async (context: RouteContext) => {
      const back = holderPath(context);
      await runForm(context, command, spec, { id: context.params.id });
      return redirect(back);
    },
  } satisfies Route;
}

export const membershipRoutes: Route[] = [
  { method: 'GET', pattern: '/members', handler: (c) => page(membersPage(c.db, c.url)) },
  { method: 'GET', pattern: '/members.csv', handler: (c) => membersCsv(c.db, c.url) },
  {
    method: 'GET',
    pattern: '/members/:id',
    handler: (c) => page(memberRecordPage(c.db, c.actor, c.params.id ?? '')),
  },
  post('/companies/:id/membership', openFor('companyId', companyPath)),
  post('/contacts/:id/membership', openFor('contactId', contactPath)),
  changeMembership('membership.close', { closedOn: 'text' }, 'writer'),
  changeMembership('membership.reopen', {}, 'manager'),
  changeMembership(
    'membership.correct',
    { memberNumber: 'text', openedOn: 'text', branchId: 'text' },
    'manager',
  ),
];

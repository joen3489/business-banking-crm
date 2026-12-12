import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { sendEnabled } from '../mail/consent.ts';
import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { listPath, prospectListCsv, prospectListPage } from './pages/prospect-list.ts';
import { prospectingPage } from './pages/prospect-index.ts';
import { convertConfirmPage, entryCompanyId, relationshipNotes } from './pages/prospect-flag.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';

const RETURN_TO = /^\/(contacts|companies|referral-sources)\/[^/?#\\]+$/;

/** Adds the checked contacts and companies, or the one on a record page, to a list. */
async function addEntries(context: RouteContext) {
  const form = await readForm(context);
  const listId = form.get('listId') ?? '';
  if (!listId) {
    throw new AppError(400, 'Choose a list');
  }
  runCommand(context.db, context.actor, {
    command: 'prospectEntry.add',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: {
      listId,
      contactIds: form.getAll('contactId'),
      companyIds: form.getAll('companyId'),
      referralSourceIds: form.getAll('referralSourceId'),
    },
  });
  const back = form.get('returnTo') ?? '';
  return redirect(`${RETURN_TO.test(back) ? back : listPath(listId)}?saved=listed`);
}

/** A POST on one entry of the list in the path; 404 when the entry is on another list. */
type Before = (context: RouteContext, listId: string) => Promise<RouteResult | undefined>;

function entryAction(verb: string, command: string, spec: FieldSpec, before?: Before): Route {
  return {
    method: 'POST',
    pattern: `/prospecting/:id/entries/:entry/${verb}`,
    access: 'writer',
    handler: async (context) => {
      const listId = context.params.id ?? '';
      const sight = sightOf(context.db, context.actor);
      const found = context.db
        .prepare(
          `SELECT 1 FROM prospect_entries e
           WHERE e.id = ? AND e.list_id = ? AND ${visibleSql(sight, 'prospect_entries', 'e')}`,
        )
        .get(context.params.entry ?? '', listId);
      if (!found) {
        throw new AppError(404, 'Not found');
      }
      const early = await before?.(context, listId);
      if (early) {
        return early;
      }
      await runForm(context, command, spec, { id: context.params.entry });
      return redirect(listPath(listId));
    },
  };
}

function listAction(verb: string, command: string, spec: FieldSpec): Route {
  return {
    method: 'POST',
    pattern: `/prospecting/:id/${verb}`,
    access: 'writer',
    handler: async (context) => {
      const id = context.params.id ?? '';
      await runForm(context, command, spec, { id });
      return redirect(command.endsWith('archive') ? '/prospecting' : listPath(id));
    },
  };
}

/** Marking Converted on a company someone else works asks first, on a second page. */
const confirmConversion: Before = async (context, listId) => {
  const form = await readForm(context);
  if (form.get('status') !== 'converted' || form.has('confirmRelationship')) {
    return undefined;
  }
  const entryId = context.params.entry ?? '';
  const notes = relationshipNotes(context.db, context.actor, entryCompanyId(context.db, entryId));
  if (notes.length === 0) {
    return undefined;
  }
  const row = context.db
    .prepare('SELECT version FROM prospect_entries WHERE id = ?')
    .get(entryId) as { version: number };
  const action = listPath(listId, `/entries/${encodeURIComponent(entryId)}/status`);
  return page(convertConfirmPage({ notes, action, version: row.version, back: listPath(listId) }));
};

const CREATE_LIST: FieldSpec = { name: 'text', description: 'text', ownerId: 'text' };

export const prospectingRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/prospecting',
    handler: (context) => page(prospectingPage(context.db, context.actor, context.url)),
  },
  {
    method: 'POST',
    pattern: '/prospecting',
    access: 'writer',
    handler: async (context) => {
      const created = await runForm(context, 'prospectList.create', CREATE_LIST);
      return redirect(listPath(created.id));
    },
  },
  { method: 'POST', pattern: '/prospecting/add', access: 'writer', handler: addEntries },
  {
    method: 'GET',
    pattern: '/prospecting/:id/csv',
    handler: (context) =>
      prospectListCsv(context.db, context.actor, context.params.id ?? '', context.url),
  },
  {
    method: 'GET',
    pattern: '/prospecting/:id',
    handler: (context) =>
      page(
        prospectListPage(
          context.db,
          context.actor,
          context.params.id ?? '',
          context.url,
          sendEnabled(context.auth),
        ),
      ),
  },
  listAction('rename', 'prospectList.rename', { name: 'text', description: 'text' }),
  listAction('archive', 'prospectList.archive', {}),
  listAction('restore', 'prospectList.restore', {}),
  entryAction('status', 'prospectEntry.setStatus', { status: 'text' }, confirmConversion),
  entryAction('follow-up', 'prospectEntry.setFollowUp', { date: 'text' }),
  entryAction('note', 'prospectEntry.note', { note: 'text' }),
  entryAction('remove', 'prospectEntry.remove', {}),
  entryAction('contact', 'prospectEntry.addContact', {
    firstName: 'text',
    lastName: 'text',
    email: 'text',
    phone: 'text',
    role: 'text',
    confirmDuplicate: 'flag',
  }),
];

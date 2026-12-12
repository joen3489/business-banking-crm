import { AppError } from '../errors.ts';
import { listParams } from './list-defaults.ts';
import { page, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { boardPage, firstBoardKey } from './pages/boards.ts';
import { dealPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

/** A POST about one deal's people: run the command, then return to the deal. */
function peopleAction(command: string, verb: string, spec: FieldSpec, idName: string): Route {
  return {
    method: 'POST',
    pattern: `/deals/:id/${verb}`,
    access: 'writer',
    handler: async (context: RouteContext) => {
      const id = context.params.id ?? '';
      await runForm(context, command, spec, { [idName]: id });
      return redirect(dealPath(id));
    },
  };
}

const NEW_PERSON_FIELDS: FieldSpec = {
  firstName: 'text',
  lastName: 'text',
  title: 'text',
  email: 'text',
  phone: 'text',
  companyRole: 'text',
  dealRole: 'text',
  confirmDuplicate: 'flag',
};

/** A new person typed on the deal: created at the company, put on the deal, and back to the deal. */
const addNewPerson: Route = {
  method: 'POST',
  pattern: '/deals/:id/contacts/new',
  access: 'writer',
  handler: async (context: RouteContext) => {
    const id = context.params.id ?? '';
    await runForm(context, 'dealContact.addNew', NEW_PERSON_FIELDS, { dealId: id });
    return redirect(`${dealPath(id)}?saved=person`);
  },
};

const ROLE_FIELDS: FieldSpec = { contactId: 'text', role: 'text', makePrimary: 'flag' };

/** B3b: this module's routes, spread into the route table in routes.ts. */
export const boardRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/boards',
    handler: (context) => {
      const key = firstBoardKey(context.db);
      if (!key) {
        throw new AppError(404, 'There is no pipeline to show');
      }
      return redirect(`/boards/${encodeURIComponent(key)}`);
    },
  },
  {
    method: 'GET',
    pattern: '/boards/:pipelineKey',
    handler: (context) => {
      const key = context.params.pipelineKey ?? '';
      return page(
        boardPage(context.db, context.actor, key, listParams(context, 'boards', 'owner')),
      );
    },
  },
  peopleAction('dealContact.add', 'contacts', ROLE_FIELDS, 'dealId'),
  addNewPerson,
  peopleAction(
    'dealContact.remove',
    'contacts/remove',
    { contactId: 'text', role: 'text' },
    'dealId',
  ),
  peopleAction('deal.setPrimaryContact', 'primary-contact', { contactId: 'text' }, 'id'),
];

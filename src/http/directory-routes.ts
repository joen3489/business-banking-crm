import { emailExtras } from './email-routes.ts';
import { teamDefaultRedirect } from './list-defaults.ts';
import type { CustomObject } from '../domain/custom-fields.ts';
import { customCreateInput } from './custom-form.ts';
import { sendEnabled } from '../mail/consent.ts';
import { filesExtras } from './files-routes.ts';
import type { FieldSpec } from './forms.ts';
import { page, redirect, runForm } from './forms.ts';
import { companyPath, contactPath } from './paths.ts';
import { companiesCsv, companiesPage } from './pages/company-list.ts';
import { companyPage, COMPANY_SPEC, newCompanyPage } from './pages/companies.ts';
import { contactsCsv, contactsPage } from './pages/contact-list.ts';
import { contactPage, CONTACT_SPEC, NEW_CONTACT_SPEC, newContactPage } from './pages/contacts.ts';
import { duplicatesPage } from './pages/duplicates.ts';
import { COMPANY_MERGE, CONTACT_MERGE, mergeNotice, mergedRedirect } from './merge-routes.ts';
import { cardSavedNotice } from './pages/card-new.ts';
import { AppError } from '../errors.ts';
import { clearSavedRow } from './mail-unlogged-routes.ts';
import type { SafeHtml } from './html.ts';
import type { Route, RouteContext } from './router.ts';

const NOTE: FieldSpec = { note: 'text' };

type Parent = { table: string; column: string; paramName: string; path: (id: string) => string };

const COMPANY_LINK: Parent = {
  table: 'company_contacts',
  column: 'company_id',
  paramName: 'id',
  path: companyPath,
};
const CONTACT_LINK: Parent = { ...COMPANY_LINK, column: 'contact_id', path: contactPath };
const CONTACT_METHOD: Parent = { ...CONTACT_LINK, table: 'contact_methods' };

/** Runs a command on a child row (`:child`) and returns to its parent's page; 404 if not under it. */
function childAction(command: string, spec: FieldSpec, parent: Parent) {
  return async (context: RouteContext) => {
    const parentId = context.params[parent.paramName] ?? '';
    const found = context.db
      .prepare(`SELECT 1 FROM ${parent.table} WHERE id = ? AND ${parent.column} = ?`)
      .get(context.params.child ?? '', parentId);
    if (!found) {
      throw new AppError(404, 'Not found');
    }
    await runForm(context, command, spec, { id: context.params.child });
    return redirect(parent.path(parentId));
  };
}

function recordAction(command: string, spec: FieldSpec, path: (id: string) => string) {
  return async (context: RouteContext) => {
    const id = context.params.id ?? '';
    await runForm(context, command, spec, { id });
    return redirect(path(id));
  };
}

function createAction(
  command: string,
  spec: FieldSpec,
  path: (id: string) => string,
  object: CustomObject,
) {
  return async (context: RouteContext) => {
    const created = await runForm(context, command, spec, await customCreateInput(context, object));
    return redirect(path(created.id));
  };
}

function addChild(command: string, spec: FieldSpec, key: string, path: (id: string) => string) {
  return async (context: RouteContext) => {
    const id = context.params.id ?? '';
    await runForm(context, command, spec, { [key]: id });
    return redirect(path(id));
  };
}

const post = (pattern: string, handler: Route['handler']): Route => ({
  method: 'POST',
  pattern,
  access: 'writer',
  handler,
});
const get = (pattern: string, handler: Route['handler'], access: Route['access'] = 'staff') =>
  ({ method: 'GET', pattern, access, handler }) satisfies Route;

const noticeOf = (notice: SafeHtml | undefined) => (notice ? { notice } : {});

const OWNER: FieldSpec = { ownerId: 'text' };
const METHOD_ADD: FieldSpec = { kind: 'text', value: 'text', label: 'text' };
const METHOD_EDIT: FieldSpec = { value: 'text', label: 'text' };
const PERSON_ADD: FieldSpec = {
  contactId: 'text',
  role: 'text',
  ownershipBps: 'percent',
  startedOn: 'text',
};

const ROLE_EDIT: FieldSpec = { role: 'text', ownershipBps: 'percent', startedOn: 'text' };

export const directoryRoutes: Route[] = [
  get(
    '/companies',
    (c) => teamDefaultRedirect(c, 'companies') ?? page(companiesPage(c.db, c.actor, c.url)),
  ),
  get('/companies.csv', (c) => companiesCsv(c.db, c.actor, c.url)),
  get('/contacts.csv', (c) => contactsCsv(c.db, c.actor, c.url)),
  get('/companies/new', (c) => page(newCompanyPage(c.db, c.url)), 'writer'),
  get('/companies/duplicates', (c) => page(duplicatesPage(c.db, c.actor)), 'manager'),
  get('/companies/:id', async (c) => {
    const id = c.params.id ?? '';
    const moved = mergedRedirect(c.db, COMPANY_MERGE, id);
    if (moved) {
      return moved;
    }
    return page(
      companyPage(c.db, c.actor, id, {
        ...(await filesExtras(c, 'company', id)),
        ...emailExtras(c, 'company', id),
        ...noticeOf(mergeNotice(c.db, c.actor, c.url, COMPANY_MERGE)),
      }),
    );
  }),
  post(
    '/companies',
    createAction(
      'company.create',
      { ...COMPANY_SPEC, confirmDuplicate: 'flag' },
      companyPath,
      'company',
    ),
  ),
  post('/companies/:id/update', recordAction('company.update', COMPANY_SPEC, companyPath)),
  post('/companies/:id/owner', recordAction('company.setOwner', OWNER, companyPath)),
  post('/companies/:id/archive', recordAction('company.archive', {}, companyPath)),
  post('/companies/:id/restore', recordAction('company.restore', {}, companyPath)),
  post(
    '/companies/:id/people',
    addChild('companyContact.add', PERSON_ADD, 'companyId', companyPath),
  ),
  post('/companies/:id/people/:child/end', childAction('companyContact.end', {}, COMPANY_LINK)),
  post(
    '/companies/:id/people/:child/update',
    childAction('companyContact.update', ROLE_EDIT, COMPANY_LINK),
  ),
  get(
    '/contacts',
    (c) =>
      teamDefaultRedirect(c, 'contacts') ??
      page(contactsPage(c.db, c.actor, c.url, sendEnabled(c.auth))),
  ),
  get('/contacts/new', (c) => page(newContactPage(c.db, c.url)), 'writer'),
  get('/contacts/:id', async (c) => {
    const id = c.params.id ?? '';
    const moved = mergedRedirect(c.db, CONTACT_MERGE, id);
    if (moved) {
      return moved;
    }
    return page(
      contactPage(c.db, c.actor, id, {
        ...(await filesExtras(c, 'contact', id)),
        ...emailExtras(c, 'contact', id),
        notice: cardSavedNotice(c.url) ?? mergeNotice(c.db, c.actor, c.url, CONTACT_MERGE),
      }),
    );
  }),
  post('/contacts', async (c) => {
    const created = await createAction(
      'contact.create',
      NEW_CONTACT_SPEC,
      contactPath,
      'contact',
    )(c);
    await clearSavedRow(c);
    return created;
  }),
  post('/contacts/:id/update', recordAction('contact.update', CONTACT_SPEC, contactPath)),
  post('/contacts/:id/owner', recordAction('contact.setOwner', OWNER, contactPath)),
  post('/contacts/:id/archive', recordAction('contact.archive', {}, contactPath)),
  post('/contacts/:id/restore', recordAction('contact.restore', {}, contactPath)),
  post('/contacts/:id/met', recordAction('contact.markMet', {}, contactPath)),
  post(
    '/contacts/:id/do-not-email',
    recordAction('contact.setDoNotEmail', NOTE, (id) => contactPath(id, '?saved=do-not-email')),
  ),
  post(
    '/contacts/:id/email-allowed',
    recordAction('contact.clearDoNotEmail', NOTE, (id) => contactPath(id, '?saved=email-allowed')),
  ),
  post(
    '/contacts/:id/purpose',
    recordAction('contact.recordBusinessPurpose', { reason: 'text' }, contactPath),
  ),
  post(
    '/contacts/:id/methods',
    addChild('contactMethod.add', METHOD_ADD, 'contactId', contactPath),
  ),
  post(
    '/contacts/:id/methods/:child/update',
    childAction('contactMethod.update', METHOD_EDIT, CONTACT_METHOD),
  ),
  post(
    '/contacts/:id/methods/:child/primary',
    childAction('contactMethod.makePrimary', {}, CONTACT_METHOD),
  ),
  post(
    '/contacts/:id/methods/:child/email-works',
    childAction('contactMethod.clearBounce', { note: 'text' }, CONTACT_METHOD),
  ),
  post(
    '/contacts/:id/methods/:child/remove',
    childAction('contactMethod.remove', {}, CONTACT_METHOD),
  ),
  post('/contacts/:id/roles/:child/end', childAction('companyContact.end', {}, CONTACT_LINK)),
  post(
    '/contacts/:id/roles/:child/update',
    childAction('companyContact.update', ROLE_EDIT, CONTACT_LINK),
  ),
];

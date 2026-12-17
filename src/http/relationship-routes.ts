import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import { parseDollars } from '../money.ts';
import { clearSavedRow } from './mail-unlogged-routes.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { startRelationshipPage } from './pages/relationship-start.ts';
import { RELATIONSHIP_ACTION, newRelationshipPage } from './pages/relationship-new.ts';
import { companyPath, dealPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

const text = (form: URLSearchParams, name: string): string | null =>
  (form.get(name) ?? '').trim() || null;

const START_FIELDS: FieldSpec = {
  pipelineId: 'text',
  name: 'text',
  estimatedSizeCents: 'dollars',
  expectedCloseOn: 'text',
};

const PERSON_FIELDS = ['ContactId', 'FirstName', 'LastName', 'Title', 'Email', 'Phone'];

function personInput(form: URLSearchParams, prefix: string): Record<string, unknown> | null {
  if (!PERSON_FIELDS.some((name) => text(form, `${prefix}${name}`))) {
    return null;
  }
  return {
    contactId: text(form, `${prefix}ContactId`),
    firstName: text(form, `${prefix}FirstName`),
    lastName: text(form, `${prefix}LastName`),
    title: text(form, `${prefix}Title`),
    email: text(form, `${prefix}Email`),
    phone: text(form, `${prefix}Phone`),
    companyRole: text(form, `${prefix}CompanyRole`),
    dealRole: text(form, `${prefix}DealRole`),
    confirmDuplicate: form.has('confirmDuplicate'),
  };
}

function companyInput(form: URLSearchParams): Record<string, unknown> | null {
  if (text(form, 'companyId')) {
    return null;
  }
  return {
    legalName: text(form, 'companyLegalName') ?? '',
    entityType: text(form, 'companyEntityType'),
    website: text(form, 'companyWebsite'),
    phone: text(form, 'companyPhone'),
    confirmDuplicate: form.has('confirmDuplicate'),
  };
}

function dealInput(form: URLSearchParams): Record<string, unknown> | null {
  const pipelineId = text(form, 'dealPipelineId');
  if (!pipelineId) {
    return null;
  }
  const amount = text(form, 'dealRequestedAmountDollars');
  return {
    pipelineId,
    name: text(form, 'dealName'),
    product: text(form, 'dealProduct'),
    requestedAmountCents: amount === null ? null : parseDollars(amount),
    expectedCloseOn: text(form, 'dealExpectedCloseOn'),
  };
}

async function createRelationship(context: RouteContext) {
  const form = await readForm(context);
  const result = runCommand(context.db, context.actor, {
    command: 'relationship.create',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: {
      companyId: text(form, 'companyId'),
      company: companyInput(form),
      primary: personInput(form, 'primary') ?? {},
      second: personInput(form, 'second'),
      deal: dealInput(form),
      referralSourceId: text(form, 'referralSourceId'),
    },
  }) as { dealId: string | null; companyId: string };
  await clearSavedRow(context);
  return redirect(result.dealId ? dealPath(result.dealId) : companyPath(result.companyId));
}

export const relationshipRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/relationships/new',
    access: 'writer',
    handler: (context) => page(newRelationshipPage(context.db)),
  },
  { method: 'POST', pattern: RELATIONSHIP_ACTION, access: 'writer', handler: createRelationship },
  {
    method: 'GET',
    pattern: '/companies/:id/relationship',
    access: 'writer',
    handler: (context) =>
      page(startRelationshipPage(context.db, context.actor, context.params.id ?? '')),
  },
  {
    method: 'POST',
    pattern: '/companies/:id/relationship',
    access: 'writer',
    handler: async (context) => {
      // The form always names the pipeline; a bare post starts nothing.
      if (!(await readForm(context)).get('pipelineId')) {
        throw new AppError(400, 'Choose a relationship pipeline');
      }
      const started = await runForm(context, 'deal.startRelationship', START_FIELDS, {
        companyId: context.params.id,
      });
      return redirect(`${dealPath(started.id)}?saved=relationship`);
    },
  },
];

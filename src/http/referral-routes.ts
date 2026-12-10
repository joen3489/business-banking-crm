import { roleMayAccess } from './router.ts';
import type { Route, RouteContext } from './router.ts';
import { customCreateInput } from './custom-form.ts';
import { page, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { referralSourcesCsv, referralSourcesPage } from './pages/referral-list.ts';
import { newReferralSourcePage, referralSourcePage } from './pages/referral-record.ts';
import { companyPath, dealPath, referralSourcePath } from './paths.ts';

const SOURCE_FIELDS: FieldSpec = {
  kind: 'text',
  name: 'text',
  contactId: 'text',
  companyId: 'text',
  userId: 'text',
  ownerId: 'text',
  notes: 'text',
};

/** A POST on the referral source in the path: run the command, return to its page. */
function sourceAction(verb: string, command: string, spec: FieldSpec): Route {
  return {
    method: 'POST',
    pattern: `/referral-sources/:id/${verb}`,
    access: 'writer',
    handler: async (context: RouteContext) => {
      const id = context.params.id ?? '';
      await runForm(context, command, spec, { id });
      return redirect(referralSourcePath(id));
    },
  };
}

export const referralRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/referral-sources',
    handler: (context) =>
      page(
        referralSourcesPage(
          context.db,
          context.actor,
          context.url,
          roleMayAccess('writer', context.actor.role),
        ),
      ),
  },
  {
    method: 'GET',
    pattern: '/referral-sources.csv',
    handler: (context) => referralSourcesCsv(context.db, context.actor, context.url),
  },
  {
    method: 'GET',
    pattern: '/referral-sources/new',
    access: 'writer',
    handler: (context) => page(newReferralSourcePage(context.db, context.actor)),
  },
  {
    method: 'POST',
    pattern: '/referral-sources',
    access: 'writer',
    handler: async (context) => {
      const created = await runForm(
        context,
        'referralSource.create',
        SOURCE_FIELDS,
        await customCreateInput(context, 'referral_source'),
      );
      return redirect(referralSourcePath(created.id));
    },
  },
  {
    method: 'GET',
    pattern: '/referral-sources/:id',
    handler: (context) =>
      page(referralSourcePage(context.db, context.actor, context.params.id ?? '')),
  },
  sourceAction('update', 'referralSource.update', SOURCE_FIELDS),
  sourceAction('deactivate', 'referralSource.deactivate', {}),
  sourceAction('activate', 'referralSource.activate', {}),
  {
    method: 'POST',
    pattern: '/deals/:id/referral',
    access: 'writer',
    handler: async (context) => {
      const id = context.params.id ?? '';
      await runForm(
        context,
        'deal.setReferral',
        { referralSourceId: 'text', referredOn: 'text' },
        { id },
      );
      return redirect(dealPath(id));
    },
  },
  {
    method: 'POST',
    pattern: '/companies/:id/first-referral',
    access: 'manager',
    handler: async (context) => {
      const id = context.params.id ?? '';
      await runForm(context, 'company.setFirstReferral', { referralSourceId: 'text' }, { id });
      return redirect(companyPath(id));
    },
  },
];

import { AppError } from '../errors.ts';
import { lookupCompany } from '../enrichment/lookup.ts';
import { PROVIDER_IDS } from '../enrichment/types.ts';
import type { ProviderId } from '../enrichment/types.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { enrichmentSettingsPage } from './pages/enrichment-settings.ts';
import { companyPath } from './paths.ts';
import type { Route } from './router.ts';

const PROFILE = '#profile';

export const enrichmentRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/admin/enrichment',
    access: 'admin',
    handler: (context) => page(enrichmentSettingsPage(context.db)),
  },
  {
    method: 'POST',
    pattern: '/companies/:id/enrich',
    access: 'manager',
    handler: async (context) => {
      const runtime = context.auth.enrichment;
      if (!runtime) {
        throw new AppError(404, 'Enrichment is not set up');
      }
      const form = await readForm(context);
      const chosen = form.getAll('provider');
      const providers = PROVIDER_IDS.filter((id: ProviderId) => chosen.includes(id));
      const id = context.params.id ?? '';
      const key = form.get('idempotencyKey') ?? undefined;
      await lookupCompany(context.db, runtime, context.actor, id, providers, key || undefined);
      return redirect(`${companyPath(id)}${PROFILE}`);
    },
  },
  {
    method: 'POST',
    pattern: '/companies/:id/profile-facts/:factId/accept',
    access: 'writer',
    handler: async (context) => {
      const extra = { id: context.params.id, factId: context.params.factId };
      await runForm(context, 'company.acceptProfileFact', { factVersion: 'int' }, extra);
      return redirect(`${companyPath(context.params.id ?? '')}${PROFILE}`);
    },
  },
];

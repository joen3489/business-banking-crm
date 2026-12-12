import { AppError } from '../errors.ts';
import { startBulk } from '../enrichment/bulk.ts';
import { send } from '../enrichment/call.ts';
import { lookupCompany } from '../enrichment/lookup.ts';
import { PROVIDER_IDS } from '../enrichment/types.ts';
import type { ProviderId } from '../enrichment/types.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { bulkPage, runPage, runPath } from './pages/enrichment-bulk.ts';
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
      const people = form.get('people') === '1';
      const options = { people };
      await lookupCompany(
        context.db,
        runtime,
        context.actor,
        id,
        providers,
        key || undefined,
        options,
      );
      return redirect(`${companyPath(id)}${PROFILE}`);
    },
  },
  {
    method: 'GET',
    pattern: '/enrichment/bulk',
    access: 'manager',
    handler: (context) => page(bulkPage(context.db, context.actor, context.url)),
  },
  {
    method: 'POST',
    pattern: '/enrichment/runs',
    access: 'manager',
    handler: async (context) => {
      const runtime = context.auth.enrichment;
      if (!runtime) {
        throw new AppError(404, 'Enrichment is not set up');
      }
      const form = await readForm(context);
      const chosen = form.getAll('provider');
      const input = {
        companyIds: form.getAll('companyId'),
        providers: PROVIDER_IDS.filter((id: ProviderId) => chosen.includes(id)),
        people: form.get('people') === '1',
      };
      const key = form.get('idempotencyKey') || undefined;
      const run = send(context.db, context.actor, 'enrichment.startRun', input, key) as {
        id: string;
      };
      // The lookups go on after the answer is sent; a second submission finds the run already going.
      void startBulk(context.db, runtime, context.actor, run.id);
      return redirect(runPath(run.id));
    },
  },
  {
    method: 'GET',
    pattern: '/enrichment/runs/:id',
    access: 'manager',
    handler: (context) => page(runPage(context.db, context.params.id ?? '')),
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

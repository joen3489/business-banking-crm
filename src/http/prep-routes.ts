import { AppError } from '../errors.ts';
import { refreshIndustry } from '../enrichment/industry.ts';
import { page, readForm, redirect } from './forms.ts';
import { prepSheetPage } from './pages/prep-sheet.ts';
import { relationshipSummaryPage } from './pages/relationship-summary.ts';
import { companyPath } from './paths.ts';
import type { Route } from './router.ts';

export const prepRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/companies/:id/prep',
    handler: (context) => {
      const id = context.params.id ?? '';
      if (context.url.searchParams.get('view') === 'summary') {
        const printedAt = new Date().toISOString();
        return page(relationshipSummaryPage(context.db, context.actor, id, printedAt));
      }
      const meeting = context.url.searchParams.get('meeting') || null;
      return page(prepSheetPage(context.db, context.actor, id, meeting));
    },
  },
  {
    method: 'POST',
    pattern: '/companies/:id/refresh-industry',
    access: 'manager',
    handler: async (context) => {
      const runtime = context.auth.enrichment;
      if (!runtime) {
        throw new AppError(404, 'Enrichment is not set up');
      }
      const id = context.params.id ?? '';
      const company = context.db
        .prepare('SELECT naics_code FROM companies WHERE id = ?')
        .get(id) as { naics_code: string | null } | undefined;
      if (!company) {
        throw new AppError(404, 'Company not found');
      }
      if (!company.naics_code || !/^\d{2,6}$/.test(company.naics_code)) {
        throw new AppError(409, 'Add a NAICS code to the company first.');
      }
      const form = await readForm(context);
      const key = form.get('idempotencyKey') || undefined;
      await refreshIndustry(context.db, runtime, context.actor, company.naics_code, key);
      const back =
        form.get('to') === 'prep'
          ? `${companyPath(id, '/prep')}#industry`
          : `${companyPath(id)}#profile`;
      return redirect(back);
    },
  },
];

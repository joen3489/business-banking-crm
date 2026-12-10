import { runCommand } from '../commands/index.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { page, parseExpectedVersion, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { companyPath, dealPath } from './paths.ts';
import { ordersCsvRows, vendorsCsvRows } from './pages/vendor-csv.ts';
import { ordersPage, vendorsPage } from './pages/vendor-list.ts';
import { csvResult } from './pages/widgets.ts';
import type { Route, RouteContext } from './router.ts';

const MARK_SPEC: FieldSpec = { status: 'text', reviewOn: 'text', notes: 'text' };

/** Runs a vendor command whose categories come from a multi-select, then returns to the company. */
function companyVendorAction(
  verb: string,
  command: string,
  spec: FieldSpec,
  withCategories: boolean,
) {
  const route: Route = {
    method: 'POST',
    pattern: verb ? `/companies/:id/vendor/${verb}` : '/companies/:id/vendor',
    access: command === 'vendor.update' ? 'writer' : 'manager',
    handler: async (context: RouteContext) => {
      const companyId = context.params.id ?? '';
      const form = await readForm(context);
      const categories = withCategories ? { categories: form.getAll('categories') } : {};
      runCommand(context.db, context.actor, {
        command,
        idempotencyKey: form.get('idempotencyKey') ?? '',
        input: { ...fieldsOf(form, spec), companyId, ...categories },
        expectedVersion: parseExpectedVersion(form.get('expectedVersion')),
      });
      return redirect(companyPath(companyId));
    },
  };
  return route;
}

function fieldsOf(form: URLSearchParams, spec: FieldSpec): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const name of Object.keys(spec)) {
    const value = (form.get(name) ?? '').trim();
    fields[name] = value === '' ? null : value;
  }
  return fields;
}

function engagementAction(verb: string, command: string, spec: FieldSpec): Route {
  return {
    method: 'POST',
    pattern: `/deals/:id/vendors/:engagement/${verb}`,
    access: 'writer',
    handler: async (context: RouteContext) => {
      const dealId = context.params.id ?? '';
      const id = context.params.engagement ?? '';
      const sight = sightOf(context.db, context.actor);
      const found = context.db
        .prepare(
          `SELECT 1 FROM deal_vendors e
           WHERE e.id = ? AND e.deal_id = ? AND ${visibleSql(sight, 'deal_vendors', 'e')}`,
        )
        .get(id, dealId);
      if (!found) {
        throw new AppError(404, 'Not found');
      }
      await runForm(context, command, spec, { id });
      return redirect(dealPath(dealId));
    },
  };
}

async function addEngagement(context: RouteContext) {
  const dealId = context.params.id ?? '';
  const form = await readForm(context);
  const [vendorId = '', category = ''] = (form.get('vendorChoice') ?? '').split(':');
  if (!vendorId || !category) {
    throw new AppError(400, 'Choose a vendor');
  }
  await runForm(
    context,
    'dealVendor.add',
    { contactId: 'text', newContactName: 'text', orderedOn: 'text', feeCents: 'dollars' },
    { dealId, vendorId, category, orderedOn: form.get('orderedOn') || configuredToday() },
  );
  return redirect(dealPath(dealId));
}

export const vendorRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/vendors',
    handler: (context) =>
      page(vendorsPage(context.db, context.actor, context.url, configuredToday())),
  },
  {
    method: 'GET',
    pattern: '/vendors.csv',
    handler: (context) =>
      csvResult(
        'vendors.csv',
        vendorsCsvRows(context.db, context.actor, context.url, configuredToday()),
      ),
  },
  {
    method: 'GET',
    pattern: '/vendors/orders.csv',
    handler: (context) =>
      csvResult(
        'vendor-orders.csv',
        ordersCsvRows(context.db, context.actor, context.url, configuredToday()),
      ),
  },
  {
    method: 'GET',
    pattern: '/vendors/orders',
    handler: (context) =>
      page(ordersPage(context.db, context.actor, context.url, configuredToday())),
  },
  companyVendorAction('', 'vendor.create', MARK_SPEC, true),
  companyVendorAction('update', 'vendor.update', { notes: 'text' }, true),
  companyVendorAction('status', 'vendor.setStatus', { status: 'text', reviewOn: 'text' }, false),
  { method: 'POST', pattern: '/deals/:id/vendors', access: 'writer', handler: addEngagement },
  engagementAction('update', 'dealVendor.update', {
    category: 'text',
    contactId: 'text',
    newContactName: 'text',
    orderedOn: 'text',
    feeCents: 'dollars',
  }),
  engagementAction('receive', 'dealVendor.receive', { receivedOn: 'text', feeCents: 'dollars' }),
  engagementAction('cancel', 'dealVendor.cancel', {}),
];

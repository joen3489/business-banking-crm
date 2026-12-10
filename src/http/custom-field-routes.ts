import { runCommand } from '../commands/index.ts';
import { customFields, isCustomObject } from '../domain/custom-fields.ts';
import type { CustomField, CustomObject } from '../domain/custom-fields.ts';
import { AppError } from '../errors.ts';
import { parseDollars } from '../money.ts';
import { page, parseExpectedVersion, readForm, redirect, runForm } from './forms.ts';
import { customFieldsPage } from './pages/custom-fields.ts';
import { valueFieldName, versionFieldName } from './pages/custom-details.ts';
import { companyPath, contactPath, dealPath, loanPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

const BASE = '/admin/custom-fields';
const RECORD_PATHS: Record<CustomObject, (id: string) => string> = {
  contact: contactPath,
  company: companyPath,
  deal: dealPath,
  loan: loanPath,
};

function definitionAction(command: string, spec: Record<string, 'text' | 'flag'>, withId = true) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, withId ? { id: context.params.id } : {});
    return redirect(BASE);
  };
}

/** A posted dollar amount becomes cents text; anything else is passed on for the command to check. */
function postedValue(field: CustomField, form: URLSearchParams): string {
  const text = (form.get(valueFieldName(field)) ?? '').trim();
  if (field.kind !== 'money' || text === '') {
    return text;
  }
  const cents = parseDollars(text);
  if (Number.isNaN(cents)) {
    throw new AppError(400, `${field.label} must be a dollar amount such as 1,250.00`);
  }
  return String(cents);
}

async function saveValues(context: RouteContext) {
  const object = context.params.object ?? '';
  const recordId = context.params.id ?? '';
  if (!isCustomObject(object)) {
    throw new AppError(404, 'Not found');
  }
  const form = await readForm(context);
  const values = customFields(context.db, object).map((field) => ({
    fieldId: field.id,
    value: postedValue(field, form),
    version: parseExpectedVersion(form.get(versionFieldName(field))) ?? 0,
  }));
  runCommand(context.db, context.actor, {
    command: 'customValue.setMany',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: { object, recordId, values },
  });
  return redirect(RECORD_PATHS[object](recordId));
}

export const customFieldRoutes: Route[] = [
  {
    method: 'GET',
    pattern: BASE,
    access: 'admin',
    handler: (context) => page(customFieldsPage(context.db)),
  },
  {
    method: 'POST',
    pattern: BASE,
    access: 'admin',
    handler: definitionAction(
      'customField.create',
      { object: 'text', label: 'text', kind: 'text', helpText: 'text', required: 'flag' },
      false,
    ),
  },
  {
    method: 'POST',
    pattern: `${BASE}/:id/relabel`,
    access: 'admin',
    handler: definitionAction('customField.relabel', {
      label: 'text',
      helpText: 'text',
      required: 'flag',
    }),
  },
  {
    method: 'POST',
    pattern: `${BASE}/:id/move`,
    access: 'admin',
    handler: definitionAction('customField.move', { direction: 'text' }),
  },
  {
    method: 'POST',
    pattern: `${BASE}/:id/archive`,
    access: 'admin',
    handler: definitionAction('customField.archive', {}),
  },
  {
    method: 'POST',
    pattern: `${BASE}/:id/restore`,
    access: 'admin',
    handler: definitionAction('customField.restore', {}),
  },
  {
    method: 'POST',
    pattern: '/custom-values/:object/:id',
    access: 'writer',
    handler: saveValues,
  },
];

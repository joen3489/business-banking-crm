import { customFields } from '../domain/custom-fields.ts';
import type { CustomField, CustomObject, DealScope } from '../domain/custom-fields.ts';
import { AppError } from '../errors.ts';
import { parseDollars } from '../money.ts';
import { readForm } from './forms.ts';
import { valueFieldName } from './pages/custom-details.ts';
import type { RouteContext } from './router.ts';

/**
 * A posted dollar amount becomes cents text and several choices one comma-separated text; anything
 * else is passed on for the command to check.
 */
export function postedValue(field: CustomField, form: URLSearchParams): string {
  if (field.kind === 'multi_choice') {
    return form.getAll(valueFieldName(field)).join(',');
  }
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

/** The `custom` input of a create command: one entry per active field of the type, as posted. */
export async function customCreateInput(
  context: RouteContext,
  object: CustomObject,
): Promise<{ custom: { fieldId: string; value: string }[] }> {
  const form = await readForm(context);
  const scope: DealScope | undefined =
    object === 'deal'
      ? { product: form.get('product') ?? '', pipelineId: form.get('pipelineId') ?? '' }
      : undefined;
  const custom = customFields(context.db, object, false, scope).map((field) => ({
    fieldId: field.id,
    value: postedValue(field, form),
  }));
  return { custom };
}

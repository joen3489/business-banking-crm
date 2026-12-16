import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { pickerChoices } from '../../domain/choices.ts';
import {
  customFields,
  customValues,
  dealProduct,
  fieldVocabulary,
  productNames,
} from '../../domain/custom-fields.ts';
import type { CustomField, CustomObject, StoredValue } from '../../domain/custom-fields.ts';
import { labelOf } from '../../domain/vocab.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pill } from './layout-widgets.ts';
import { addDetails, longDate } from './record-layout.ts';
import {
  dateField,
  moneyField,
  postForm,
  selectField,
  textAreaField,
  textField,
} from './widgets.ts';
import type { Option } from './widgets.ts';

/** The URL a record's custom values post to. */
export function customValuesPath(object: CustomObject, recordId: string): string {
  return `/custom-values/${object}/${encodeURIComponent(recordId)}`;
}

export const valueFieldName = (field: CustomField) => `cf_${field.id}`;
export const versionFieldName = (field: CustomField) => `cfv_${field.id}`;

function userName(db: DatabaseSync, id: string): string {
  const row = db.prepare('SELECT display_name FROM users WHERE id = ?').get(id) as
    { display_name: string } | undefined;
  return row?.display_name ?? 'removed user';
}

/** A stored value as people read it. Archived choices keep their label. */
export function displayValue(
  db: DatabaseSync,
  field: Pick<CustomField, 'kind' | 'choice_list'>,
  value: string,
): string {
  switch (field.kind) {
    case 'money':
      return formatCents(Number(value));
    case 'date':
      return longDate(value);
    case 'yes_no':
    case 'choice':
      return labelOf(fieldVocabulary(field), value);
    case 'user':
      return userName(db, value);
    default:
      return value;
  }
}

function userChoices(db: DatabaseSync, current: string): Option[] {
  const rows = db
    .prepare("SELECT id, display_name, status FROM users WHERE status = 'active' OR id = ?")
    .all(current) as { id: string; display_name: string; status: string }[];
  return rows.map(
    (row) =>
      [
        row.id,
        row.status === 'active' ? row.display_name : `${row.display_name} (inactive)`,
      ] as const,
  );
}

export function pickerFor(db: DatabaseSync, field: CustomField, value: string): Option[] {
  if (field.kind === 'user') {
    return userChoices(db, value);
  }
  return pickerChoices(fieldVocabulary(field), value).map(([key, text]) => [key, text] as const);
}

const PICKED_KINDS = ['yes_no', 'choice', 'user'];

function typedInput(field: CustomField, name: string, label: string, held?: StoredValue) {
  const value = held?.value ?? '';
  switch (field.kind) {
    case 'long_text':
      return textAreaField(label, name, value, 2000);
    case 'money':
      return moneyField(label, name, held ? Number(value) : null);
    case 'date':
      return dateField(label, name, value);
    default:
      return textField(label, name, value, { max: field.kind === 'text' ? 200 : 20 });
  }
}

function inputFor(db: DatabaseSync, field: CustomField, held: StoredValue | undefined) {
  const name = valueFieldName(field);
  const only = field.products ? ` (${productNames(field.products)} only)` : '';
  const label = `${field.label}${only}${field.required ? ' (required)' : ''}`;
  if (!PICKED_KINDS.includes(field.kind)) {
    return typedInput(field, name, label, held);
  }
  const value = held?.value ?? '';
  return selectField(label, name, pickerFor(db, field, value), value, 'Not set');
}

/**
 * The inputs of a new-record form: every active field of the type, empty, with the record page's
 * widgets. A new deal passes its product, so fields meant for other products are left out.
 */
export function newRecordInputs(
  db: DatabaseSync,
  object: CustomObject,
  product?: string,
): SafeHtml[] {
  return customFields(db, object, false, product).map((field) => inputFor(db, field, undefined));
}

function versionInput(field: CustomField, held: StoredValue | undefined): SafeHtml {
  return html`<input
    type="hidden"
    name="${versionFieldName(field)}"
    value="${held?.version ?? 0}"
  />`;
}

function valueRow(db: DatabaseSync, field: CustomField, held: StoredValue | undefined): SafeHtml {
  const shown = held ? displayValue(db, field, held.value) : '';
  const missing = field.required && !held ? pill('Needed', 'warn') : '';
  return html`<div>
    <dt>${field.label}</dt>
    <dd>
      ${shown} ${missing}${field.help_text ? html`<div class="sub">${field.help_text}</div>` : ''}
    </dd>
  </div>`;
}

/** The labels of required custom fields a record has no value for, for the "Needed" line of a summary. */
export function missingRequiredLabels(
  db: DatabaseSync,
  object: CustomObject,
  recordId: string,
): string[] {
  const product = object === 'deal' ? dealProduct(db, recordId) : undefined;
  const values = customValues(db, object, recordId);
  return customFields(db, object, false, product)
    .filter((field) => field.required && !values.has(field.id))
    .map((field) => field.label);
}

function editForm(
  db: DatabaseSync,
  object: CustomObject,
  recordId: string,
  fields: CustomField[],
  values: Map<string, StoredValue>,
): SafeHtml {
  const action = customValuesPath(object, recordId);
  const inputs = fields.flatMap((field) => [
    inputFor(db, field, values.get(field.id)),
    versionInput(field, values.get(field.id)),
  ]);
  return addDetails({
    id: 'more-details',
    summary: 'Edit more details',
    formAction: action,
    body: postForm(action, 'Save details', inputs),
  });
}

/** The "More details" card of a record page: its custom fields and values, with a folded edit form for writers. */
export function customDetailsCard(
  db: DatabaseSync,
  actor: Actor,
  object: CustomObject,
  recordId: string,
): SafeHtml {
  const product = object === 'deal' ? dealProduct(db, recordId) : undefined;
  const fields = customFields(db, object, false, product);
  if (fields.length === 0) {
    return html``;
  }
  const values = customValues(db, object, recordId);
  const rows = fields.map((field) => valueRow(db, field, values.get(field.id)));
  const edit = actor.role === 'analyst' ? '' : editForm(db, object, recordId, fields, values);
  return card(
    'More details',
    html`<dl class="summary">${rows}</dl>
      ${edit}`,
  );
}

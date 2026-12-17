import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { pickerChoices } from '../../domain/choices.ts';
import {
  customFields,
  customValues,
  dealScope,
  fieldVocabulary,
  scopeLine,
  sectionGroups,
} from '../../domain/custom-fields.ts';
import type {
  CustomField,
  CustomObject,
  DealScope,
  StoredValue,
} from '../../domain/custom-fields.ts';
import { labelOf } from '../../domain/vocab.ts';
import { formatCents, formatRate, formatWholeDollars } from '../../money.ts';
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

/**
 * A stored value as people read it. Archived choices keep their label. Money is whole dollars
 * on pages; `exactMoney` keeps the cents for CSV downloads.
 */
export function displayValue(
  db: DatabaseSync,
  field: Pick<CustomField, 'kind' | 'choice_list'>,
  value: string,
  exactMoney = false,
): string {
  switch (field.kind) {
    case 'money':
      return exactMoney ? formatCents(Number(value)) : formatWholeDollars(Number(value));
    case 'percent':
      return formatRate(Number(value));
    case 'multi_choice':
      return value
        .split(',')
        .map((key) => labelOf(fieldVocabulary(field), key))
        .join(', ');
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

/** A multi-select of a field's active choices, with the record's own archived ones kept. */
function choicesInput(field: CustomField, name: string, label: string, value: string) {
  const held = value ? value.split(',') : [];
  const vocabulary = fieldVocabulary(field);
  const active = pickerChoices(vocabulary, '');
  const kept = held
    .filter((key) => !active.some(([option]) => option === key))
    .flatMap((key) => pickerChoices(vocabulary, key).filter(([option]) => option === key));
  const options: Option[] = [...active, ...kept].map(([key, text]) => [key, text] as const);
  return selectField(label, name, options, held, undefined, true);
}

function typedInput(field: CustomField, name: string, label: string, held?: StoredValue) {
  const value = held?.value ?? '';
  switch (field.kind) {
    case 'long_text':
      return textAreaField(label, name, value, 2000);
    case 'money':
      return moneyField(label, name, held ? Number(value) : null);
    case 'percent':
      return textField(`${label} (%)`, name, held ? String(Number(value) / 100) : '', {
        max: 10,
        inputmode: 'decimal',
      });
    case 'date':
      return dateField(label, name, value);
    default:
      return textField(label, name, value, { max: field.kind === 'text' ? 200 : 20 });
  }
}

function inputFor(db: DatabaseSync, field: CustomField, held: StoredValue | undefined) {
  const name = valueFieldName(field);
  const limited = field.products !== null || field.pipelines !== null;
  const only = limited ? ` (${scopeLine(db, field)} only)` : '';
  const label = `${field.label}${only}${field.required ? ' (required)' : ''}`;
  const value = held?.value ?? '';
  if (field.kind === 'multi_choice') {
    return choicesInput(field, name, label, value);
  }
  if (!PICKED_KINDS.includes(field.kind)) {
    return typedInput(field, name, label, held);
  }
  return selectField(label, name, pickerFor(db, field, value), value, 'Not set');
}

/**
 * The inputs of a new-record form: every active field of the type, empty, with the record page's
 * widgets. A new deal passes its pipeline and product, so fields meant for others are left out.
 */
export function newRecordInputs(
  db: DatabaseSync,
  object: CustomObject,
  scope?: DealScope,
): SafeHtml[] {
  return sectionGroups(customFields(db, object, false, scope)).flatMap((group) => [
    sectionHeading(group.section),
    ...group.fields.map((field) => inputFor(db, field, undefined)),
  ]);
}

/** A section's heading on a record page or form; nothing for fields outside a section. */
function sectionHeading(section: string | null): SafeHtml {
  return section ? html`<h3 class="field-section">${section}</h3>` : html``;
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
  const scope = object === 'deal' ? dealScope(db, recordId) : undefined;
  const values = customValues(db, object, recordId);
  return customFields(db, object, false, scope)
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
  const inputs = sectionGroups(fields).flatMap((group) => [
    sectionHeading(group.section),
    ...group.fields.flatMap((field) => [
      inputFor(db, field, values.get(field.id)),
      versionInput(field, values.get(field.id)),
    ]),
  ]);
  return addDetails({
    id: 'more-details',
    summary: 'Edit more details',
    formAction: action,
    body: postForm(action, 'Save details', inputs),
  });
}

/** Active fields that hold a value on the record but no longer apply to it (a deal moved product or pipeline). */
function otherSavedFields(
  db: DatabaseSync,
  object: CustomObject,
  shown: CustomField[],
  values: Map<string, StoredValue>,
): CustomField[] {
  const ids = new Set(shown.map((field) => field.id));
  return customFields(db, object).filter((field) => !ids.has(field.id) && values.has(field.id));
}

/** The folded "Other saved fields" line: values kept from fields that do not apply here. */
function otherSavedLine(
  db: DatabaseSync,
  fields: CustomField[],
  values: Map<string, StoredValue>,
): SafeHtml {
  if (fields.length === 0) {
    return html``;
  }
  const lines = fields.map(
    (field) =>
      html`<li>
        ${field.label}: ${displayValue(db, field, values.get(field.id)?.value ?? '')}
        <span class="sub">(${scopeLine(db, field)} only)</span>
      </li>`,
  );
  return html`<details class="other-saved">
    <summary>Other saved fields (${fields.length})</summary>
    <p class="sub">
      Kept from fields that do not apply to this record now. They show again if it changes back.
    </p>
    <ul>
      ${lines}
    </ul>
  </details>`;
}

/** The "More details" card of a record page: its custom fields and values, with a folded edit form for writers. */
export function customDetailsCard(
  db: DatabaseSync,
  actor: Actor,
  object: CustomObject,
  recordId: string,
): SafeHtml {
  const scope = object === 'deal' ? dealScope(db, recordId) : undefined;
  const fields = customFields(db, object, false, scope);
  const values = customValues(db, object, recordId);
  const other = otherSavedFields(db, object, fields, values);
  if (fields.length === 0 && other.length === 0) {
    return html``;
  }
  const rows = sectionGroups(fields).map(
    (group) =>
      html`${sectionHeading(group.section)}
        <dl class="summary">
          ${group.fields.map((field) => valueRow(db, field, values.get(field.id)))}
        </dl>`,
  );
  const edit =
    actor.role === 'analyst' || fields.length === 0
      ? ''
      : editForm(db, object, recordId, fields, values);
  return card('More details', html`${rows} ${otherSavedLine(db, other, values)} ${edit}`);
}

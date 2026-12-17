import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { FILTER_PREFIX, filterableFields } from '../../domain/custom-filters.ts';
import { customFields } from '../../domain/custom-fields.ts';
import type { CustomField, CustomObject } from '../../domain/custom-fields.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { displayValue, pickerFor } from './custom-details.ts';
import { dateField, selectField, textField } from './widgets.ts';
import type { ListColumn } from './table.ts';
import { CUSTOM_COLUMN_PREFIX } from '../../domain/list-columns.ts';

function rangeInputs(field: CustomField, params: URLSearchParams): SafeHtml[] {
  const name = `${FILTER_PREFIX}${field.id}`;
  const held = (suffix: string) => params.get(`${name}_${suffix}`) ?? '';
  if (field.kind === 'date') {
    return [
      dateField(`${field.label} from`, `${name}_min`, held('min')),
      dateField(`${field.label} to`, `${name}_max`, held('max')),
    ];
  }
  const unit = { money: ' ($)', percent: ' (%)' }[field.kind] ?? '';
  return [
    textField(`${field.label} from${unit}`, `${name}_min`, held('min'), { max: 20 }),
    textField(`${field.label} to${unit}`, `${name}_max`, held('max'), { max: 20 }),
  ];
}

function filterInputs(db: DatabaseSync, field: CustomField, params: URLSearchParams): SafeHtml[] {
  const name = `${FILTER_PREFIX}${field.id}`;
  const held = params.get(name) ?? '';
  switch (field.kind) {
    case 'choice':
    case 'multi_choice':
    case 'yes_no':
    case 'user':
      return [selectField(field.label, name, pickerFor(db, field, ''), held, 'Any')];
    case 'number':
    case 'money':
    case 'percent':
    case 'date':
      return rangeInputs(field, params);
    default:
      return [textField(`${field.label} contains`, name, held, { max: 100 })];
  }
}

/** The filter inputs of a list's filter form: one set per field the admin flagged as filterable. */
export function customFilterInputs(
  db: DatabaseSync,
  object: CustomObject,
  params: URLSearchParams,
): SafeHtml[] {
  return filterableFields(db, object).flatMap((field) => filterInputs(db, field, params));
}

/** The custom-filter part of a query string, to carry on a CSV link; empty or starting with "&". */
export function customQuery(params: URLSearchParams): string {
  const kept = new URLSearchParams();
  for (const [name, value] of params) {
    if (name.startsWith(FILTER_PREFIX) && value !== '') {
      kept.append(name, value);
    }
  }
  const text = kept.toString();
  return text ? `&${text}` : '';
}

/** Fields flagged "show in list": each adds a column to its list. */
export function listColumnFields(db: DatabaseSync, object: CustomObject): CustomField[] {
  return customFields(db, object).filter((field) => field.show_in_list === 1);
}

export function listColumnHeaders(fields: CustomField[]): string[] {
  return fields.map((field) => field.label);
}

/** A function giving a record's column texts; `exactMoney` keeps cents for CSV downloads. */
export function listColumnValues(
  db: DatabaseSync,
  fields: CustomField[],
  exactMoney = false,
): (id: string) => string[] {
  const held = new Map<string, string>();
  for (const field of fields) {
    const rows = db
      // Values are looked up only by the ids of rows the list already shows, which passed sight.
      .prepare(`SELECT ${SIGHT_CHECKED} record_id, value FROM custom_values WHERE field_id = ?`)
      .all(field.id) as { record_id: string; value: string }[];
    for (const row of rows) {
      held.set(`${field.id}|${row.record_id}`, displayValue(db, field, row.value, exactMoney));
    }
  }
  return (id) => fields.map((field) => held.get(`${field.id}|${id}`) ?? '');
}

/**
 * The list's custom-field columns, keyed `cf_<field id>`: shown text on the page, exact amounts in
 * a CSV. Values are read once per field for the whole list.
 */
export function customColumns<Row extends { id: string }>(
  db: DatabaseSync,
  fields: readonly CustomField[],
): ListColumn<Row>[] {
  const shown = listColumnValues(db, [...fields]);
  const exact = listColumnValues(db, [...fields], true);
  return fields.map((field, index) => ({
    key: `${CUSTOM_COLUMN_PREFIX}${field.id}`,
    heading: field.label,
    cell: (row: Row) => html`<td>${shown(row.id)[index]}</td>`,
    csv: (row: Row) => exact(row.id)[index] ?? '',
  }));
}

/** A row's custom columns as table cells. */
export function listColumnCells(texts: string[]): SafeHtml {
  return html`${texts.map((text) => html`<td>${text}</td>`)}`;
}

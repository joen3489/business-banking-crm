import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { parseDollars, parsePercent } from '../money.ts';
import { customFieldById, customFields } from './custom-fields.ts';
import type { CustomField, CustomObject } from './custom-fields.ts';

export const FILTER_PREFIX = 'cf_';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RANGE_KINDS = ['number', 'money', 'percent', 'date'];

export type CustomFilter = { field: CustomField; equals?: string; min?: string; max?: string };

/** Fields the admin offered as filters on a record type's list. */
export function filterableFields(db: DatabaseSync, object: CustomObject): CustomField[] {
  return customFields(db, object).filter((field) => field.filterable === 1);
}

/** The field named by a `cf_<id>[_min|_max]` parameter. Null when it is stale. */
function fieldOfParam(db: DatabaseSync, object: CustomObject, id: string): CustomField | null {
  if (!UUID.test(id)) {
    throw new AppError(400, 'That custom field is not available as a filter');
  }
  const field = customFieldById(db, id);
  const stale = !field || field.object !== object || field.archived_at || !field.filterable;
  return stale ? null : field;
}

function limitValue(field: CustomField, text: string): string {
  if (field.kind === 'money') {
    const cents = parseDollars(text);
    if (Number.isNaN(cents)) {
      throw new AppError(400, `${field.label} needs a dollar amount such as 1,250.00`);
    }
    return String(cents);
  }
  if (field.kind === 'percent') {
    const bps = parsePercent(text.replace(/%$/, ''));
    if (Number.isNaN(bps)) {
      throw new AppError(400, `${field.label} needs a percent such as 75`);
    }
    return String(bps);
  }
  if (field.kind === 'date') {
    if (!ISO_DATE.test(text)) {
      throw new AppError(400, `${field.label} needs a date, YYYY-MM-DD`);
    }
    return text;
  }
  if (!Number.isFinite(Number(text))) {
    throw new AppError(400, `${field.label} needs a number`);
  }
  return String(Number(text));
}

/** The custom filters in a list's query string. A parameter that is not a field id is refused; one naming a field that is archived, not filterable or of another type is ignored. */
export function readCustomFilters(
  db: DatabaseSync,
  object: CustomObject,
  params: URLSearchParams,
): CustomFilter[] {
  const found = new Map<string, CustomFilter>();
  for (const [name, raw] of params) {
    const text = raw.trim();
    if (!name.startsWith(FILTER_PREFIX)) {
      continue;
    }
    const part = /_(min|max)$/.exec(name)?.[1];
    const id = name.slice(FILTER_PREFIX.length, part ? -4 : undefined);
    const field = fieldOfParam(db, object, id);
    if (!field || text === '') {
      continue;
    }
    const filter = found.get(id) ?? { field };
    setPart(filter, part, text);
    found.set(id, filter);
  }
  return [...found.values()];
}

function setPart(filter: CustomFilter, part: string | undefined, text: string): void {
  if (!part) {
    filter.equals = text;
  } else if (RANGE_KINDS.includes(filter.field.kind)) {
    filter[part === 'min' ? 'min' : 'max'] = limitValue(filter.field, text);
  }
}

function likeText(text: string): string {
  return `%${text.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** The equals part: text contains, several choices include the chosen one, anything else is exact. */
function equalsSql(field: CustomField, equals: string): { clause: string; param: string } {
  if (field.kind === 'text' || field.kind === 'long_text') {
    return { clause: "lower(value) LIKE ? ESCAPE '\\'", param: likeText(equals) };
  }
  if (field.kind === 'multi_choice') {
    return { clause: "instr(',' || value || ',', ',' || ? || ',') > 0", param: equals };
  }
  return { clause: 'value = ?', param: equals };
}

function matchSql(filter: CustomFilter): { sql: string; params: string[] } {
  const { field } = filter;
  const clauses: string[] = [];
  const params: string[] = [];
  const column = field.kind === 'date' ? 'value' : 'CAST(value AS REAL)';
  if (filter.equals !== undefined) {
    const { clause, param } = equalsSql(field, filter.equals);
    clauses.push(clause);
    params.push(param);
  }
  if (filter.min !== undefined) {
    clauses.push(`${column} >= ?`);
    params.push(filter.min);
  }
  if (filter.max !== undefined) {
    clauses.push(`${column} <= ?`);
    params.push(filter.max);
  }
  return { sql: clauses.join(' AND '), params };
}

/** Ids of the records that satisfy every filter (all of them, so a record needs a value for each); null when nothing is filtered. */
export function matchingRecordIds(db: DatabaseSync, filters: CustomFilter[]): Set<string> | null {
  let ids = null as Set<string> | null;
  for (const filter of filters) {
    const { sql, params } = matchSql(filter);
    if (!sql) {
      continue;
    }
    const rows = db
      .prepare(`SELECT ${SIGHT_CHECKED} record_id FROM custom_values WHERE field_id = ? AND ${sql}`)
      .all(filter.field.id, ...params) as { record_id: string }[];
    const these = new Set(rows.map((row) => row.record_id));
    ids = ids ? new Set([...ids].filter((id) => these.has(id))) : these;
  }
  return ids;
}

/** Keeps the rows that pass the list's custom filters. */
export function applyCustomFilters<Row extends { id: string }>(
  db: DatabaseSync,
  object: CustomObject,
  params: URLSearchParams,
  rows: Row[],
): Row[] {
  const ids = matchingRecordIds(db, readCustomFilters(db, object, params));
  return ids ? rows.filter((row) => ids.has(row.id)) : rows;
}

import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Actor } from '../auth/actor.ts';
import { SYSTEM_SIGHT, sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { labelOf } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { parseDollars, parsePercent } from '../money.ts';
import { COUNT_SORT, splitGroup } from './builder-definition.ts';
import type { BuilderDefinition, ReportFilter } from './builder-definition.ts';
import { resolveObject } from './builder-custom.ts';
import { bindSight, builderField } from './builder-fields.ts';
import { relativeRange } from './relative-dates.ts';
import { configuredToday } from '../dates.ts';
import { withViewer } from './builder-users.ts';
import type { BuilderField, BuilderObject } from './builder-fields.ts';
import type { Cell, Section } from './table.ts';

type Param = string | number;
type Clause = { sql: string; params: Param[] };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_IN_VALUES = 20;

/** A typed filter value; a value that does not fit its field's type is a 400. */
function typedValue(field: BuilderField, text: string): Param {
  const value = text.trim();
  let converted: Param = value;
  if (field.type === 'money') {
    converted = parseDollars(value);
  } else if (field.type === 'bps') {
    converted = parsePercent(value);
  } else if (field.type === 'number') {
    converted = /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
  } else if (field.type === 'date' && !ISO_DATE.test(value)) {
    converted = Number.NaN;
  }
  if (typeof converted === 'number' && Number.isNaN(converted)) {
    throw new AppError(400, `"${value}" is not a valid value for ${field.label}.`);
  }
  return converted;
}

function filterTarget(field: BuilderField): string {
  return field.filterSql ?? field.sql;
}

function collation(field: BuilderField): string {
  return field.type === 'text' ? ' COLLATE NOCASE' : '';
}

function listValues(filter: ReportFilter, field: BuilderField): Param[] {
  const parts = filter.value.split(',').filter((part) => part.trim() !== '');
  if (parts.length === 0 || parts.length > MAX_IN_VALUES) {
    throw new AppError(
      400,
      `Give 1 to ${MAX_IN_VALUES} comma-separated values for ${field.label}.`,
    );
  }
  return parts.map((part) => typedValue(field, part));
}

function relativeClause(filter: ReportFilter, field: BuilderField, today: string): Clause {
  const range = relativeRange(filter.value, today);
  if (!range || field.type !== 'date') {
    throw new AppError(400, `"${filter.value}" is not a relative date for ${field.label}.`);
  }
  return { sql: `${filterTarget(field)} BETWEEN ? AND ?`, params: range };
}

/** One filter as SQL with bound values; the SQL text comes only from the allow-list. */
function compileFilter(filter: ReportFilter, field: BuilderField, today: string): Clause {
  const target = filterTarget(field);
  const nocase = collation(field);
  switch (filter.op) {
    case 'relative':
      return relativeClause(filter, field, today);
    case 'empty':
      return { sql: `(${target} IS NULL OR ${target} = '')`, params: [] };
    case 'not_empty':
      return { sql: `(${target} IS NOT NULL AND ${target} <> '')`, params: [] };
    case 'contains': {
      const escaped = typedValue(field, filter.value)
        .toString()
        .replaceAll(/[\\%_]/g, '\\$&');
      return { sql: `${target} LIKE ? ESCAPE '\\'`, params: [`%${escaped}%`] };
    }
    case 'neq':
      return { sql: `${target} IS NOT ?${nocase}`, params: [typedValue(field, filter.value)] };
    case 'in': {
      const values = listValues(filter, field);
      const marks = values.map(() => '?').join(', ');
      return { sql: `${target} IN (${marks})`, params: values };
    }
    case 'gte':
      return { sql: `${target} >= ?`, params: [typedValue(field, filter.value)] };
    case 'lte':
      return { sql: `${target} <= ?`, params: [typedValue(field, filter.value)] };
    case 'between':
      return {
        sql: `${target} BETWEEN ? AND ?`,
        params: [typedValue(field, filter.value), typedValue(field, filter.value2)],
      };
    default:
      return { sql: `${target} = ?${nocase}`, params: [typedValue(field, filter.value)] };
  }
}

function whereClause(
  definition: BuilderDefinition,
  object: BuilderObject,
  viewerId: string | undefined,
  sight: Sight,
  today: string,
): Clause {
  const sql: string[] = object.where ? [object.where] : [];
  if (object.scoped) {
    sql.push(visibleSql(sight, ...object.scoped));
  }
  const params: Param[] = [];
  for (const filter of definition.filters) {
    const field = builderField(object, filter.field);
    if (!field) {
      throw new AppError(400, `Unknown field "${filter.field}".`);
    }
    const clause = compileFilter(
      field.type === 'user' ? withViewer(filter, viewerId) : filter,
      field,
      today,
    );
    sql.push(clause.sql);
    params.push(...clause.params);
  }
  return { sql: sql.length > 0 ? `WHERE ${sql.join(' AND ')}` : '', params };
}

function fieldsOf(object: BuilderObject, keys: string[]): BuilderField[] {
  return keys.flatMap((key) => builderField(object, key) ?? []);
}

type Plan = {
  select: string[];
  groupSql: string;
  order: string;
  headers: string[];
  shown: BuilderField[];
  grouped: boolean;
  /** Grouped reports: how many leading columns are groups; the count follows them. */
  groupCount?: number;
  /** List reports: the shown column that links to each row's record page, and the page's path. */
  link?: { index: number; path: (id: string) => string };
  /** List reports: other shown columns that link to a record, read from the row's `lN` column. */
  links?: { index: number; path: (id: string) => string }[];
};

const BUCKET_SQL: Record<string, (sql: string) => string> = {
  month: (sql) => `substr(${sql}, 1, 7)`,
  quarter: (sql) =>
    `substr(${sql}, 1, 4) || '-Q' || ((CAST(substr(${sql}, 6, 2) AS INTEGER) + 2) / 3)`,
};

type Group = { field: BuilderField; sql: string; label: string; spec: string };

/** A group choice as SQL: the field, or the month or quarter of a date field. */
function groupOf(object: BuilderObject, spec: string): Group {
  const { key, bucket } = splitGroup(spec);
  const field = builderField(object, key);
  if (!field) {
    throw new AppError(400, 'Unknown group field.');
  }
  const bucketSql = BUCKET_SQL[bucket];
  if (!bucket) {
    return { field, sql: field.sql, label: field.label, spec };
  }
  if (!bucketSql || field.type !== 'date') {
    throw new AppError(400, `${field.label} cannot be grouped by ${bucket}.`);
  }
  return {
    field: { ...field, type: 'text' },
    sql: bucketSql(field.sql),
    label: `${field.label} (${bucket})`,
    spec,
  };
}

function sortAliasOf(definition: BuilderDefinition, groups: Group[], money: BuilderField[]) {
  const sortKey = definition.sort?.field ?? groups[0]?.spec;
  const groupIndex = groups.findIndex(
    (group) => group.spec === sortKey || group.field.key === sortKey,
  );
  if (sortKey === COUNT_SORT) {
    return `c${groups.length}`;
  }
  if (groupIndex >= 0) {
    return `c${groupIndex}`;
  }
  return `c${money.findIndex((field) => field.key === sortKey) + groups.length + 1}`;
}

/** Grouped: one or two groups, a count and a sum of each selected money column. */
function groupedPlan(definition: BuilderDefinition, object: BuilderObject): Plan {
  const groups = [definition.groupBy, definition.groupBy2].flatMap((spec) =>
    spec ? [groupOf(object, spec)] : [],
  );
  const money = fieldsOf(object, definition.columns).filter(
    (field) => field.type === 'money' && !groups.some((group) => group.field.key === field.key),
  );
  const select = [
    ...groups.map((group, index) => `${group.sql} AS c${index}`),
    `count(*) AS c${groups.length}`,
    ...money.map((f, i) => `sum(${f.sql}) AS c${i + groups.length + 1}`),
  ];
  const direction = definition.sort?.direction === 'desc' ? 'DESC' : 'ASC';
  const groupAliases = groups.map((_group, index) => `c${index}`).join(', ');
  return {
    select,
    groupSql: `GROUP BY ${groups.map((group) => group.sql).join(', ')}`,
    grouped: true,
    groupCount: groups.length,
    order: `ORDER BY ${sortAliasOf(definition, groups, money)} ${direction}, ${groupAliases}`,
    headers: [
      ...groups.map((group) => group.label),
      'Count',
      ...money.map((field) => `Total ${field.label.toLowerCase()}`),
    ],
    shown: [...groups.map((group) => group.field), ...money],
  };
}

function listPlan(definition: BuilderDefinition, object: BuilderObject): Plan {
  const shown = fieldsOf(object, definition.columns);
  const sorted = definition.sort ? builderField(object, definition.sort.field) : undefined;
  const direction = definition.sort?.direction === 'desc' ? 'DESC' : 'ASC';
  const leading = sorted ? `${sorted.sql} ${direction}, ` : '';
  const named = shown.findIndex((field) => field.key === object.link?.nameField);
  const others = (object.links ?? []).flatMap((link) => {
    const index = shown.findIndex((field) => field.key === link.field);
    return index < 0 ? [] : [{ index, idSql: link.idSql, path: link.path }];
  });
  return {
    groupSql: '',
    grouped: false,
    select: [
      ...shown.map((field, index) => `${field.sql} AS c${index}`),
      `${object.idSql} AS rid`,
      ...others.map((link) => `${link.idSql} AS l${link.index}`),
    ],
    links: others,
    link: object.link ? { index: Math.max(named, 0), path: object.link.path } : undefined,
    order: `ORDER BY ${leading}${object.idSql}`,
    headers: shown.map((field) => field.label),
    shown,
  };
}

function toCell(field: BuilderField, value: unknown): Cell {
  if (value === null || value === undefined) {
    return null;
  }
  if (field.type === 'money') {
    return { cents: Number(value) };
  }
  if (field.type === 'bps') {
    return { bps: Number(value) };
  }
  if (field.type === 'vocab' && field.vocab) {
    return labelOf(field.vocab, String(value));
  }
  return typeof value === 'number' ? value : String(value);
}

const NUMERIC_TYPES = ['money', 'bps', 'number'];

function numericColumns(plan: Plan): number[] {
  const columns: number[] = [];
  plan.shown.forEach((field, index) => {
    const position = plan.grouped && index >= (plan.groupCount ?? 1) ? index + 2 : index + 1;
    if (NUMERIC_TYPES.includes(field.type)) {
      columns.push(position);
    }
  });
  return plan.grouped
    ? [...columns, (plan.groupCount ?? 1) + 1].sort((left, right) => left - right)
    : columns;
}

/** Where a list row's cell links to: the record named by its own link column, or the row itself. */
function cellHref(plan: Plan, row: Record<string, unknown>, index: number): string | null {
  const other = plan.links?.find((link) => link.index === index);
  const id = other ? row[`l${index}`] : row.rid;
  const path = other?.path ?? (plan.link?.index === index ? plan.link.path : undefined);
  return path && typeof id === 'string' ? path(id) : null;
}

/** One cell of a list row; the name column and the other record columns link to their pages. */
function linkedCell(
  plan: Plan,
  row: Record<string, unknown>,
  field: BuilderField,
  index: number,
): Cell {
  const cell = toCell(field, row[`c${index}`]);
  const href = cell === null || typeof cell === 'object' ? null : cellHref(plan, row, index);
  return href ? { text: String(cell), href } : cell;
}

function rowCells(plan: Plan, row: Record<string, unknown>): Cell[] {
  if (!plan.grouped) {
    return plan.shown.map((field, index) => linkedCell(plan, row, field, index));
  }
  const groupCount = plan.groupCount ?? 1;
  const groupCells = plan.shown
    .slice(0, groupCount)
    .map((field, index) => toCell(field, row[`c${index}`]));
  const count = row[`c${groupCount}`];
  const totals = plan.shown
    .slice(groupCount)
    .map((field, index) => toCell(field, row[`c${index + groupCount + 1}`]));
  return [...groupCells, typeof count === 'number' ? count : 0, ...totals];
}

/**
 * Runs a validated definition and returns one table section. `viewer` is who "Me" means and whose
 * sight limits the rows; with no viewer (tests, system code) "Me" is refused and every unit is seen.
 */
export function runBuilder(
  db: DatabaseSync,
  definition: BuilderDefinition,
  viewer?: Actor,
  today: string = configuredToday(),
): Section {
  const sight = viewer ? sightOf(db, viewer) : SYSTEM_SIGHT;
  const viewerId = viewer?.id;
  const found = resolveObject(db, definition.object);
  if (!found) {
    throw new AppError(400, 'Unknown report object.');
  }
  const object = bindSight(found, sight, today);
  const grouped = Boolean(definition.groupBy);
  const plan = grouped ? groupedPlan(definition, object) : listPlan(definition, object);
  const where = whereClause(definition, object, viewerId, sight, today);
  const sql = `SELECT ${plan.select.join(', ')} FROM ${object.from} ${where.sql}
    ${plan.groupSql} ${plan.order} LIMIT ?`;
  const rows = db.prepare(sql).all(...where.params, definition.limit) as Array<
    Record<string, unknown>
  >;
  return {
    slug: 'builder',
    title: object.label,
    headers: plan.headers,
    rows: rows.map((row) => rowCells(plan, row)),
    numeric: numericColumns(plan),
    empty: 'No rows match.',
  };
}

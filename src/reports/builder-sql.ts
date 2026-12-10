import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Actor } from '../auth/actor.ts';
import { SYSTEM_SIGHT, sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { labelOf } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { parseDollars, parsePercent } from '../money.ts';
import { COUNT_SORT } from './builder-definition.ts';
import type { BuilderDefinition, ReportFilter } from './builder-definition.ts';
import { resolveObject } from './builder-custom.ts';
import { bindSight, builderField } from './builder-fields.ts';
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

/** One filter as SQL with bound values; the SQL text comes only from the allow-list. */
function compileFilter(filter: ReportFilter, field: BuilderField): Clause {
  const target = filterTarget(field);
  const nocase = collation(field);
  switch (filter.op) {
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
  /** List reports: the shown column that links to each row's record page, and the page's path. */
  link?: { index: number; path: (id: string) => string };
};

/** Grouped: the group, a count and a sum of each selected money column. */
function groupedPlan(definition: BuilderDefinition, object: BuilderObject): Plan {
  const group = builderField(object, definition.groupBy ?? '');
  if (!group) {
    throw new AppError(400, 'Unknown group field.');
  }
  const money = fieldsOf(object, definition.columns).filter(
    (field) => field.type === 'money' && field.key !== group.key,
  );
  const select = [
    `${group.sql} AS c0`,
    'count(*) AS c1',
    ...money.map((f, i) => `sum(${f.sql}) AS c${i + 2}`),
  ];
  const sortKey = definition.sort?.field ?? group.key;
  let sortAlias = 'c0';
  if (sortKey === COUNT_SORT) {
    sortAlias = 'c1';
  } else if (sortKey !== group.key) {
    sortAlias = `c${money.findIndex((field) => field.key === sortKey) + 2}`;
  }
  const direction = definition.sort?.direction === 'desc' ? 'DESC' : 'ASC';
  return {
    select,
    groupSql: `GROUP BY ${group.sql}`,
    grouped: true,
    order: `ORDER BY ${sortAlias} ${direction}, c0`,
    headers: [group.label, 'Count', ...money.map((field) => `Total ${field.label.toLowerCase()}`)],
    shown: [group, ...money],
  };
}

function listPlan(definition: BuilderDefinition, object: BuilderObject): Plan {
  const shown = fieldsOf(object, definition.columns);
  const sorted = definition.sort ? builderField(object, definition.sort.field) : undefined;
  const direction = definition.sort?.direction === 'desc' ? 'DESC' : 'ASC';
  const leading = sorted ? `${sorted.sql} ${direction}, ` : '';
  const named = shown.findIndex((field) => field.key === object.link?.nameField);
  return {
    groupSql: '',
    grouped: false,
    select: [...shown.map((field, index) => `${field.sql} AS c${index}`), `${object.idSql} AS rid`],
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
    const position = plan.grouped && index > 0 ? index + 2 : index + 1;
    if (NUMERIC_TYPES.includes(field.type)) {
      columns.push(position);
    }
  });
  return plan.grouped ? [...columns, 2].sort((left, right) => left - right) : columns;
}

function rowCells(plan: Plan, row: Record<string, unknown>): Cell[] {
  if (!plan.grouped) {
    return plan.shown.map((field, index) => {
      const cell = toCell(field, row[`c${index}`]);
      const id = row.rid;
      if (plan.link?.index !== index || cell === null || typeof id !== 'string') {
        return cell;
      }
      return typeof cell === 'object' ? cell : { text: String(cell), href: plan.link.path(id) };
    });
  }
  const [group, ...sums] = plan.shown;
  const count = typeof row.c1 === 'number' ? row.c1 : 0;
  const totals = sums.map((field, index) => toCell(field, row[`c${index + 2}`]));
  return [group ? toCell(group, row.c0) : null, count, ...totals];
}

/**
 * Runs a validated definition and returns one table section. `viewer` is who "Me" means and whose
 * sight limits the rows; with no viewer (tests, system code) "Me" is refused and every unit is seen.
 */
export function runBuilder(
  db: DatabaseSync,
  definition: BuilderDefinition,
  viewer?: Actor,
): Section {
  const sight = viewer ? sightOf(db, viewer) : SYSTEM_SIGHT;
  const viewerId = viewer?.id;
  const found = resolveObject(db, definition.object);
  if (!found) {
    throw new AppError(400, 'Unknown report object.');
  }
  const object = bindSight(found, sight);
  const grouped = Boolean(definition.groupBy);
  const plan = grouped ? groupedPlan(definition, object) : listPlan(definition, object);
  const where = whereClause(definition, object, viewerId, sight);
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

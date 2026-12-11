import { z } from 'zod';
import { AppError } from '../errors.ts';
import { builderField, builderObject, BUILDER_OBJECTS } from './builder-fields.ts';
import type { BuilderField, BuilderObject } from './builder-fields.ts';
import { isCustomKey } from './builder-custom.ts';
import { isRelativeKey } from './relative-dates.ts';

export const FILTER_OPERATORS = [
  'eq',
  'neq',
  'in',
  'gte',
  'lte',
  'between',
  'contains',
  'empty',
  'not_empty',
  'relative',
];

/** A date field can be grouped by the month or quarter it falls in: `expected_close:month`. */
export const GROUP_BUCKETS = ['month', 'quarter'];

/** Splits a group choice into its field key and, for a date field, its bucket. */
export function splitGroup(spec: string): { key: string; bucket: string } {
  const [key = '', bucket = ''] = spec.split(':');
  return { key, bucket };
}

/** A custom field is checked against the database when the report runs; a definition alone cannot know it. */
const CUSTOM_FIELD: BuilderField = { key: '', label: 'Custom field', sql: '', type: 'text' };
export const MAX_FILTERS = 3;
export const MAX_ROWS = 5000;
export const DEFAULT_ROWS = 1000;
/** The sort key that orders grouped rows by their count. */
export const COUNT_SORT = 'count';

const filterSchema = z.strictObject({
  field: z.string().min(1).max(100),
  op: z.enum(FILTER_OPERATORS as [string, ...string[]]),
  value: z.string().max(500).default(''),
  value2: z.string().max(100).default(''),
});

const definitionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  object: z.string().min(1).max(40),
  columns: z.array(z.string().min(1).max(100)).min(1).max(20),
  filters: z.array(filterSchema).max(MAX_FILTERS).default([]),
  groupBy: z.string().max(100).nullish().default(null),
  groupBy2: z.string().max(100).nullish().default(null),
  sort: z
    .strictObject({ field: z.string().max(60), direction: z.enum(['asc', 'desc']) })
    .nullish()
    .default(null),
  limit: z.number().int().min(1).max(MAX_ROWS).default(DEFAULT_ROWS),
});

export type ReportFilter = z.infer<typeof filterSchema>;
export type BuilderDefinition = z.infer<typeof definitionSchema>;

function unknownField(key: string, object: BuilderObject): AppError {
  return new AppError(400, `Unknown field "${key}" for ${object.label.toLowerCase()}.`);
}

function requireField(object: BuilderObject, key: string): BuilderField {
  const found = builderField(object, key) ?? (isCustomKey(key) ? CUSTOM_FIELD : undefined);
  if (!found) {
    throw unknownField(key, object);
  }
  return found;
}

function requireGroup(object: BuilderObject, spec: string): void {
  const { key, bucket } = splitGroup(spec);
  const found = requireField(object, key);
  if (bucket && !GROUP_BUCKETS.includes(bucket)) {
    throw new AppError(400, `Group "${spec}" is not by month or quarter.`);
  }
  if (bucket && found.type !== 'date' && !isCustomKey(key)) {
    throw new AppError(400, `${found.label} is not a date, so it cannot be grouped by ${bucket}.`);
  }
}

function checkRelative(filter: ReportFilter, object: BuilderObject): void {
  if (filter.op !== 'relative') {
    return;
  }
  const found = requireField(object, filter.field);
  if (!isRelativeKey(filter.value) || (found.type !== 'date' && !isCustomKey(filter.field))) {
    throw new AppError(400, `"${filter.value}" is not a relative date for ${found.label}.`);
  }
}

function checkGroups(definition: BuilderDefinition, object: BuilderObject): void {
  if (definition.groupBy2 && !definition.groupBy) {
    throw new AppError(400, 'Choose the first grouping before the second.');
  }
  if (definition.groupBy && definition.groupBy === definition.groupBy2) {
    throw new AppError(400, 'The two groupings must differ.');
  }
  for (const spec of [definition.groupBy, definition.groupBy2]) {
    if (spec) {
      requireGroup(object, spec);
    }
  }
}

function checkSort(definition: BuilderDefinition, object: BuilderObject): void {
  const sort = definition.sort;
  if (!sort) {
    return;
  }
  if (!definition.groupBy) {
    requireField(object, sort.field);
    return;
  }
  const groups = [definition.groupBy, definition.groupBy2].flatMap((spec) =>
    spec ? [spec, splitGroup(spec).key] : [],
  );
  if (sort.field === COUNT_SORT || groups.includes(sort.field)) {
    return;
  }
  const sorted = requireField(object, sort.field);
  if (sorted.type !== 'money') {
    throw new AppError(400, 'A grouped report sorts by the group, the count or a money total.');
  }
}

/** Refuses any field the object's allow-list does not name. */
function checkFields(definition: BuilderDefinition, object: BuilderObject): void {
  for (const key of definition.columns) {
    requireField(object, key);
  }
  for (const filter of definition.filters) {
    requireField(object, filter.field);
    checkRelative(filter, object);
  }
  checkGroups(definition, object);
  checkSort(definition, object);
}

/** Parses and validates a definition from JSON or a form; every failure is a 400. */
export function parseDefinition(raw: unknown): BuilderDefinition {
  const parsed = definitionSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppError(400, `Invalid report definition: ${issue?.message ?? 'unreadable'}.`);
  }
  const object = builderObject(parsed.data.object);
  if (!object) {
    throw new AppError(400, `Unknown report object "${parsed.data.object}".`);
  }
  checkFields(parsed.data, object);
  return parsed.data;
}

/** The definition as the builder's GET query string. */
export function definitionQuery(definition: BuilderDefinition): URLSearchParams {
  const params = new URLSearchParams({ object: definition.object });
  for (const column of definition.columns) {
    params.append('col', column);
  }
  definition.filters.forEach((filter, index) => {
    params.set(`f${index}field`, filter.field);
    params.set(`f${index}op`, filter.op);
    params.set(`f${index}value`, filter.value);
    params.set(`f${index}value2`, filter.value2);
  });
  if (definition.groupBy) {
    params.set('group', definition.groupBy);
  }
  if (definition.groupBy2) {
    params.set('group2', definition.groupBy2);
  }
  if (definition.sort) {
    params.set('sort', definition.sort.field);
    params.set('dir', definition.sort.direction);
  }
  params.set('limit', String(definition.limit));
  return params;
}

function filtersFromQuery(params: URLSearchParams): ReportFilter[] {
  const filters: ReportFilter[] = [];
  for (let index = 0; index < MAX_FILTERS; index += 1) {
    const field = params.get(`f${index}field`) ?? '';
    if (field) {
      filters.push({
        field,
        op: params.get(`f${index}op`) ?? 'eq',
        value: params
          .getAll(`f${index}value`)
          .filter((value) => value !== '')
          .join(','),
        value2: params.get(`f${index}value2`) ?? '',
      });
    }
  }
  return filters;
}

function sortFromQuery(params: URLSearchParams): BuilderDefinition['sort'] {
  const field = params.get('sort') ?? '';
  const direction = params.get('dir') === 'desc' ? 'desc' : 'asc';
  return field ? { field, direction } : null;
}

/**
 * The query after a "Change object" press, or after the object was switched and Preview pressed:
 * only the new object (and the saved report being edited) survive, so no column, filter, group or
 * sort from the old object is left to be refused.
 */
export function objectChangeQuery(params: URLSearchParams): URLSearchParams {
  const before = params.get('from_object');
  const switched =
    params.get('action') === 'change_object' || (before && before !== params.get('object'));
  if (!switched) {
    return params;
  }
  const reset = new URLSearchParams({ object: params.get('object') ?? '' });
  const saved = params.get('saved');
  if (saved) {
    reset.set('saved', saved);
  }
  return reset;
}

/** Reads the builder's GET query into a definition; with no `object`, a starting definition. */
export function definitionFromQuery(params: URLSearchParams): BuilderDefinition {
  const key = params.get('object') ?? BUILDER_OBJECTS[0]?.key ?? '';
  const starting = builderObject(key)?.fields.slice(0, 4) ?? [];
  const columns = params.getAll('col').filter(Boolean);
  return parseDefinition({
    schemaVersion: 1,
    object: key,
    columns: columns.length > 0 ? columns : starting.map((item) => item.key),
    filters: filtersFromQuery(params),
    groupBy: params.get('group') || null,
    groupBy2: params.get('group2') || null,
    sort: sortFromQuery(params),
    limit: Number(params.get('limit') || DEFAULT_ROWS),
  });
}

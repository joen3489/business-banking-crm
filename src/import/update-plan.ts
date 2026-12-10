import type { DatabaseSync } from 'node:sqlite';
import { findRow } from '../commands/shared.ts';
import { CellError, MAPPINGS, mapRow } from './mappings.ts';
import type { Kind } from './mappings.ts';
import { resolveRow } from './resolve.ts';
import type { ResolveContext } from './resolve.ts';
import { planExtras } from './update-extras.ts';
import type { ExtrasPlan } from './update-extras.ts';
import { EXTRA_FIELDS, UPDATABLE, comparable } from './update-fields.ts';
import type { UpdateField } from './update-fields.ts';

export type FieldChange = { label: string; from: string; to: string; crm: string };

export type UpdatePlan = ExtrasPlan & {
  recordId: string;
  /** Source field to new value, for fields the CRM still holds as last imported. */
  apply: Record<string, unknown>;
  changes: FieldChange[];
  /** Fields a person changed in the CRM since the last import. */
  conflicts: FieldChange[];
  /** Changed source columns that a re-import never writes. */
  ignored: string[];
};

const TABLES: Partial<Record<Kind, string>> = {
  companies: 'companies',
  contacts: 'contacts',
  deals: 'deals',
  loans: 'loans',
};

/** Source fields shown through another name in the resolved data. */
const SAME_AS_RESOLVED = new Set(['productText', 'referralSourceText']);
const REQUIRED_FIELDS = new Set(['legalName', 'name', 'referralSourceId']);

type Previous = { payload: string; record_id: string };

function previousImport(db: DatabaseSync, kind: Kind, key: string): Previous {
  const mapping = MAPPINGS[kind];
  const row = db
    .prepare(
      `SELECT payload, record_id FROM source_records
       WHERE source_system = ? AND source_key = ? AND record_id <> ''
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(mapping.system, `${mapping.recordType}:${key}`) as Previous | undefined;
  if (!row) {
    throw new CellError('Already imported, but the record it made cannot be found');
  }
  return row;
}

function ignoredColumns(
  kind: Kind,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) {
  const handled = new Set([
    ...(UPDATABLE[kind] ?? []).map((entry) => entry.field),
    ...(EXTRA_FIELDS[kind] ?? []),
  ]);
  return MAPPINGS[kind].columns
    .filter(({ field }) => !handled.has(field) && !SAME_AS_RESOLVED.has(field))
    .filter(({ field }) => comparable(before[field]) !== comparable(after[field]))
    .map(({ header }) => header);
}

type Sides = {
  current: Record<string, unknown>;
  oldData: Record<string, unknown>;
  newData: Record<string, unknown>;
  overwrite: boolean;
};

/** One field: apply it when the CRM still holds the last imported value, hold it back when a person edited it. */
function sortField(plan: UpdatePlan, entry: UpdateField, sides: Sides): void {
  const { field, column, label } = entry;
  const from = comparable(sides.oldData[field]);
  const to = comparable(sides.newData[field]);
  const crm = comparable(sides.current[column]);
  if (from === to || crm === to || (to === '' && REQUIRED_FIELDS.has(field))) {
    return;
  }
  const change = { label, from, to, crm };
  if (crm === from || sides.overwrite) {
    plan.apply[field] = sides.newData[field];
    plan.changes.push(change);
  } else {
    plan.conflicts.push(change);
  }
}

/** Compares the old import, the new row and the CRM's current value, field by field. */
export function planUpdate(
  context: ResolveContext,
  kind: Kind,
  key: string,
  values: Record<string, unknown>,
  newData: Record<string, unknown>,
  overwrite: boolean,
): UpdatePlan {
  const table = TABLES[kind];
  const previous = previousImport(context.db, kind, key);
  const oldValues = mapRow(MAPPINGS[kind], JSON.parse(previous.payload)).values;
  const oldData = resolveRow(context, kind, key, oldValues).data;
  const current = table
    ? (findRow(context.db, table, previous.record_id) as Record<string, unknown> | undefined)
    : undefined;
  const plan: UpdatePlan = {
    recordId: previous.record_id,
    apply: {},
    changes: [],
    conflicts: [],
    extras: {},
    warnings: [],
    ignored: ignoredColumns(kind, oldValues, values),
  };
  for (const entry of current ? (UPDATABLE[kind] ?? []) : []) {
    sortField(plan, entry, { current: current ?? {}, oldData, newData, overwrite });
  }
  const sides = {
    recordId: previous.record_id,
    oldValues,
    newValues: values,
    oldData,
    newData,
    overwrite,
  };
  planExtras(context, kind, sides, plan);
  return plan;
}

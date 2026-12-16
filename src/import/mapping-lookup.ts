import { slugOf } from '../commands/choices.ts';
import type { DatabaseSync } from 'node:sqlite';
import { DEAL_ROLES, LOST_REASONS, PRODUCTS } from '../domain/vocab.ts';
import { rowName } from './headers.ts';
import { MAPPINGS, CellError, mapRow } from './mappings.ts';
import type { Kind } from './mappings.ts';
import { activeChoices } from '../domain/choices.ts';
import type { Vocabulary } from '../domain/vocab.ts';
import type { RowNote } from './summary.ts';

export type MappingKind =
  'lost_reason' | 'product' | 'owner' | 'contact_role' | 'pipeline' | 'stage';

export const MAPPING_KINDS: readonly MappingKind[] = [
  'lost_reason',
  'product',
  'owner',
  'contact_role',
  'pipeline',
  'stage',
];

export const MAPPING_TITLES: Record<MappingKind, string> = {
  lost_reason: 'Lost reasons',
  product: 'Products',
  owner: 'Owners',
  contact_role: 'Deal contact roles',
  pipeline: 'Pipelines',
  stage: 'Stages',
};

/** Source values are compared trimmed and lower-case. */
export function sourceKey(value: string): string {
  return value.trim().toLowerCase();
}

function mappedTarget(db: DatabaseSync, kind: MappingKind, value: string): string | null {
  const row = db
    .prepare('SELECT target FROM import_mappings WHERE kind = ? AND source_value = ?')
    .get(kind, sourceKey(value)) as { target: string } | undefined;
  return row?.target ?? null;
}

function vocabularyMatch(vocabulary: Vocabulary, value: string): string | null {
  const wanted = sourceKey(value);
  const found = activeChoices(vocabulary).find(
    // A label as it read before a rename ("Line of credit") still finds its key (line_of_credit).
    ([key, label]) => key === wanted || sourceKey(label) === wanted || key === slugOf(wanted),
  );
  return found?.[0] ?? null;
}

const VOCABULARIES: Partial<Record<MappingKind, Vocabulary>> = {
  lost_reason: LOST_REASONS,
  product: PRODUCTS,
  contact_role: DEAL_ROLES,
};

/** A lost reason or product key: the admin's mapping first, then a CRM key or label of the same name. */
export function vocabularyTarget(
  db: DatabaseSync,
  kind: 'lost_reason' | 'product',
  value: string,
): string | null {
  const vocabulary = VOCABULARIES[kind];
  return mappedTarget(db, kind, value) ?? (vocabulary ? vocabularyMatch(vocabulary, value) : null);
}

/** A deal contact role for a HubSpot association label: the mapping, then a role of the same name. */
export function roleTarget(db: DatabaseSync, label: string): string | null {
  return mappedTarget(db, 'contact_role', label) ?? vocabularyMatch(DEAL_ROLES, label);
}

/** The key a stage mapping is stored under: the CRM pipeline it belongs to, then the HubSpot stage. */
export function stageMappingKey(pipelineId: string, value: string): string {
  return `${pipelineId}|${sourceKey(value)}`;
}

/** The CRM pipeline for a HubSpot pipeline name: the admin's mapping, then a pipeline of the same name. */
export function pipelineTarget(db: DatabaseSync, value: string): string | null {
  const wanted = (id: string | null) =>
    id ? db.prepare('SELECT id FROM pipelines WHERE id = ? AND archived = 0').get(id) : undefined;
  const mapped = mappedTarget(db, 'pipeline', value);
  const named = db
    .prepare('SELECT id FROM pipelines WHERE name = ? COLLATE NOCASE AND archived = 0')
    .get(value.trim()) as { id: string } | undefined;
  return (wanted(mapped) ? mapped : null) ?? named?.id ?? null;
}

/** The CRM stage in a pipeline for a HubSpot stage name: the admin's mapping, then a stage of the same name. */
export function stageTarget(
  db: DatabaseSync,
  pipelineId: string,
  value: string,
): { id: string; kind: string } | null {
  const mapped = mappedTarget(db, 'stage', stageMappingKey(pipelineId, value));
  const sql = mapped
    ? 'SELECT id, kind FROM pipeline_stages WHERE id = ? AND pipeline_id = ? AND archived = 0'
    : 'SELECT id, kind FROM pipeline_stages WHERE name = ? COLLATE NOCASE AND pipeline_id = ? AND archived = 0';
  const found = db.prepare(sql).get(mapped ?? value.trim(), pipelineId) as
    { id: string; kind: string } | undefined;
  return found ?? null;
}

/** The only active user whose full name is the value (case and outer spaces ignored), or null. */
function onlyUserNamed(db: DatabaseSync, value: string): string | null {
  const found = db
    .prepare(
      "SELECT id FROM users WHERE lower(trim(display_name)) = ? AND status = 'active' LIMIT 2",
    )
    .all(value.trim().toLowerCase()) as { id: string }[];
  return found.length === 1 ? (found[0]?.id ?? null) : null;
}

/**
 * The active user an owner value stands for: a mapping, then an email address, then an exact full
 * name that only one active user has.
 */
export function ownerTarget(db: DatabaseSync, value: string): string | null {
  const mapped = mappedTarget(db, 'owner', value);
  const id =
    mapped ??
    (
      db
        .prepare("SELECT id FROM users WHERE email = ? AND status = 'active'")
        .get(sourceKey(value)) as { id: string } | undefined
    )?.id ??
    onlyUserNamed(db, value);
  const active = id
    ? db.prepare("SELECT id FROM users WHERE id = ? AND status = 'active'").get(id)
    : undefined;
  return active ? (id ?? null) : null;
}

export type Unmapped = { kind: 'lost_reason' | 'product'; value: string };

/** Mapped row values that name a lost reason or product the CRM cannot place. */
export function unmappedIn(db: DatabaseSync, values: Record<string, unknown>): Unmapped[] {
  const wanted: [Unmapped['kind'], unknown][] = [
    ['lost_reason', values.lostReasonText],
    ['product', values.productText],
  ];
  return wanted.flatMap(([kind, value]) =>
    typeof value === 'string' && vocabularyTarget(db, kind, value) === null
      ? [{ kind, value }]
      : [],
  );
}

export type UnmappedNote = { kind: string; value: string; rows: number[] };

type ReadRow = { number: number; error?: string | undefined; cells: Record<string, string> };

function usedUnmapped(db: DatabaseSync, kind: Kind, rows: ReadRow[]): UnmappedNote[] {
  const found = new Map<string, UnmappedNote>();
  for (const row of rows.filter((candidate) => !candidate.error)) {
    try {
      for (const item of unmappedIn(db, mapRow(MAPPINGS[kind], row.cells).values)) {
        const entry = found.get(`${item.kind}|${item.value}`) ?? { ...item, rows: [] };
        entry.rows.push(row.number);
        found.set(`${item.kind}|${item.value}`, entry);
      }
    } catch (error) {
      if (!(error instanceof CellError)) {
        throw error;
      }
    }
  }
  return [...found.values()];
}

/** Lost reasons and products the CRM cannot place stop the run: each becomes an error naming its rows. */
export function noteUnmapped(
  db: DatabaseSync,
  kind: Kind,
  rows: ReadRow[],
  summary: { unmapped?: UnmappedNote[]; errors: RowNote[] },
): void {
  summary.unmapped = usedUnmapped(db, kind, rows);
  for (const item of summary.unmapped) {
    const label = item.kind === 'product' ? 'Product' : 'Lost reason';
    const message = `${label} "${item.value}" has no mapping; map it under Mappings on the Imports page`;
    const first = rows.find((row) => row.number === item.rows[0]);
    const key = first?.cells[MAPPINGS[kind].keyHeader] ?? '';
    const name = first ? rowName(kind, first.cells) : '';
    summary.errors.push({ row: item.rows[0] ?? 0, message, key, name });
  }
}

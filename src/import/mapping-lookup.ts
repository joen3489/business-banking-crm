import type { DatabaseSync } from 'node:sqlite';
import { DEAL_ROLES, LOST_REASONS, PRODUCTS } from '../domain/vocab.ts';
import { MAPPINGS, CellError, mapRow } from './mappings.ts';
import type { Kind } from './mappings.ts';
import { activeChoices } from '../domain/choices.ts';
import type { Vocabulary } from '../domain/vocab.ts';

export type MappingKind = 'lost_reason' | 'product' | 'owner' | 'contact_role';

export const MAPPING_KINDS: readonly MappingKind[] = [
  'lost_reason',
  'product',
  'owner',
  'contact_role',
];

export const MAPPING_TITLES: Record<MappingKind, string> = {
  lost_reason: 'Lost reasons',
  product: 'Products',
  owner: 'Owners',
  contact_role: 'Deal contact roles',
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
    ([key, label]) => key === wanted || sourceKey(label) === wanted,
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

/** The active user an owner value stands for: a mapping, then an email address. */
export function ownerTarget(db: DatabaseSync, value: string): string | null {
  const mapped = mappedTarget(db, 'owner', value);
  const id =
    mapped ??
    (
      db
        .prepare("SELECT id FROM users WHERE email = ? AND status = 'active'")
        .get(sourceKey(value)) as { id: string } | undefined
    )?.id;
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
  summary: { unmapped?: UnmappedNote[]; errors: { row: number; message: string }[] },
): void {
  summary.unmapped = usedUnmapped(db, kind, rows);
  for (const item of summary.unmapped) {
    const label = item.kind === 'product' ? 'Product' : 'Lost reason';
    const message = `${label} "${item.value}" has no mapping; map it under Mappings on the Imports page`;
    summary.errors.push({ row: item.rows[0] ?? 0, message });
  }
}

import type { DatabaseSync } from 'node:sqlite';
import { LOST_REASONS, PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { MAPPING_KINDS, MAPPING_TITLES } from '../../import/mapping-lookup.ts';
import type { MappingKind } from '../../import/mapping-lookup.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { postForm, selectField, table, textField, userOptions, vocabOptions } from './widgets.ts';

type MappingRow = { id: string; kind: MappingKind; source_value: string; target: string };

const SOURCE_LABELS: Record<MappingKind, string> = {
  lost_reason: 'HubSpot lost reason',
  product: 'HubSpot product',
  owner: 'HubSpot owner (id, name or email)',
};

function targetLabel(db: DatabaseSync, row: MappingRow): string {
  if (row.kind === 'lost_reason') {
    return labelOf(LOST_REASONS, row.target);
  }
  if (row.kind === 'product') {
    return labelOf(PRODUCTS, row.target);
  }
  const user = db.prepare('SELECT display_name FROM users WHERE id = ?').get(row.target) as
    { display_name: string } | undefined;
  return user?.display_name ?? row.target;
}

function targetOptions(db: DatabaseSync, kind: MappingKind) {
  if (kind === 'owner') {
    return userOptions(db);
  }
  return vocabOptions(kind === 'product' ? PRODUCTS : LOST_REASONS);
}

function mappingRow(db: DatabaseSync, row: MappingRow): SafeHtml {
  return html`<tr>
    <td>${row.source_value}</td>
    <td>${targetLabel(db, row)}</td>
    <td>
      ${postForm(`/admin/imports/mappings/${encodeURIComponent(row.id)}/remove`, 'Remove', [])}
    </td>
  </tr>`;
}

function mappingCard(db: DatabaseSync, kind: MappingKind, rows: MappingRow[]): SafeHtml {
  const add = postForm(`/admin/imports/mappings/${kind}`, 'Save mapping', [
    textField(SOURCE_LABELS[kind], 'sourceValue', '', { required: true, max: 200 }),
    selectField('Becomes', 'target', targetOptions(db, kind), ''),
  ]);
  const list = table(
    ['HubSpot value', 'Becomes', 'Change'],
    rows.map((row) => mappingRow(db, row)),
    'No mappings yet.',
  );
  return card(`${MAPPING_TITLES[kind]} mappings`, html`${list} ${add}`);
}

/** One card per kind of mapping an import reads. Admin only; the commands enforce it too. */
export function mappingCards(db: DatabaseSync): SafeHtml {
  const rows = db
    .prepare('SELECT id, kind, source_value, target FROM import_mappings ORDER BY source_value')
    .all() as MappingRow[];
  return html`${MAPPING_KINDS.map((kind) =>
    mappingCard(
      db,
      kind,
      rows.filter((row) => row.kind === kind),
    ),
  )}`;
}

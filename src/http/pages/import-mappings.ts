import type { DatabaseSync } from 'node:sqlite';
import { DEAL_ROLES, LOST_REASONS, PRODUCTS, labelOf } from '../../domain/vocab.ts';
import type { Vocabulary } from '../../domain/vocab.ts';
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
  contact_role: 'HubSpot association label',
};

function targetLabel(db: DatabaseSync, row: MappingRow): string {
  if (row.kind === 'lost_reason') {
    return labelOf(LOST_REASONS, row.target);
  }
  if (row.kind === 'product') {
    return labelOf(PRODUCTS, row.target);
  }
  if (row.kind === 'contact_role') {
    return labelOf(DEAL_ROLES, row.target);
  }
  const user = db.prepare('SELECT display_name FROM users WHERE id = ?').get(row.target) as
    { display_name: string } | undefined;
  return user?.display_name ?? row.target;
}

function targetOptions(db: DatabaseSync, kind: MappingKind) {
  if (kind === 'owner') {
    return userOptions(db);
  }
  const vocabularies: Record<string, Vocabulary> = { product: PRODUCTS, contact_role: DEAL_ROLES };
  return vocabOptions(vocabularies[kind] ?? LOST_REASONS);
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

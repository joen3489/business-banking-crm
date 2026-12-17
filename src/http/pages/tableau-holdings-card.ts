import type { DatabaseSync } from 'node:sqlite';
import type { ColumnRow } from '../../tableau/feeds.ts';
import { PRODUCT_FAMILIES } from '../../domain/vocab.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { postForm, selectField, table, vocabOptions } from './widgets.ts';

registerSavedNotice('holdings', () => html`<p class="notice" role="status">Saved.</p>`);

/** Where a feed's holding mappings are saved. */
export function holdingsPath(feedId: string): string {
  return `/admin/tableau/feeds/${encodeURIComponent(feedId)}/holdings`;
}

function mappedFamilies(db: DatabaseSync, feedId: string): Map<string, string> {
  const rows = db
    .prepare('SELECT column_key, family FROM holding_columns WHERE feed_id = ?')
    .all(feedId) as { column_key: string; family: string }[];
  return new Map(rows.map((row) => [row.column_key, row.family]));
}

function columnRow(feedId: string, column: ColumnRow, family: string): SafeHtml {
  const form = postForm(holdingsPath(feedId), 'Save', [
    html`<input type="hidden" name="columnKey" value="${column.column_key}" />`,
    selectField(
      `Product family for ${column.label}`,
      'family',
      vocabOptions(PRODUCT_FAMILIES, family || null),
      family,
      'Not a product holding',
    ),
  ]);
  return html`<tr>
    <td>${column.label}</td>
    <td>${form}</td>
  </tr>`;
}

/**
 * "Product holdings": an admin says which kept columns show that a client holds a product family.
 * A value other than empty or zero then marks the family "Has" in the company's share of basket.
 */
export function holdingsCard(db: DatabaseSync, feedId: string, columns: ColumnRow[]): SafeHtml {
  const mapped = mappedFamilies(db, feedId);
  const rows = columns.map((column) =>
    columnRow(feedId, column, mapped.get(column.column_key) ?? ''),
  );
  return card(
    'Product holdings',
    html`<p>
        A client holds a product family when a column mapped to it has a value other than empty or
        zero. Booked loans count for their product's family without a mapping. Unmapped columns
        change nothing.
      </p>
      <div class="scroll-x">
        ${table(['Kept column', 'Product family'], rows, 'No kept columns.')}
      </div>`,
  );
}

import type { DatabaseSync } from 'node:sqlite';
import { loanWallSql } from '../tableau/facts-sql.ts';
import type { BuilderField, FieldType } from './builder-fields.ts';

export const TABLEAU_KEY_PREFIX = 'tableau:';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COLUMN_KEY = /^[a-z0-9_]{1,60}$/;

type KeptColumn = {
  feed_id: string;
  feed_name: string;
  key_kind: string;
  column_key: string;
  label: string;
  kind: string;
};

const TYPE_OF: Record<string, FieldType> = {
  money: 'money',
  number: 'number',
  percent: 'bps',
  text: 'text',
  date: 'date',
};

/**
 * What one client shows for a kept column: the sum over its live rows for money and numbers, the
 * average for a percent, the latest for text and dates. Rows of a loan that the viewer's team wall
 * hides are left out (`loanWallSql`), so a sum never includes a loan the viewer cannot see.
 */
function valueSql(column: KeptColumn): string {
  const wall = loanWallSql('f', `'${column.key_kind}'`);
  const aggregate =
    column.kind === 'percent'
      ? 'CAST(ROUND(avg(f.sort_value)) AS INTEGER)'
      : column.kind === 'text' || column.kind === 'date'
        ? 'max(f.value_text)'
        : 'sum(f.sort_value)';
  return `(SELECT ${aggregate} FROM client_facts f
    JOIN tableau_rows r ON r.feed_id = f.feed_id AND r.key_text = f.row_key
    WHERE f.company_id = c.id AND f.feed_id = '${column.feed_id}'
      AND f.column_key = '${column.column_key}' AND r.stale_at IS NULL AND ${wall})`;
}

/** The report fields for the kept columns of every feed, one set per feed, on the companies object. */
export function tableauFields(db: DatabaseSync): BuilderField[] {
  const columns = db
    .prepare(
      `SELECT d.id AS feed_id, d.name AS feed_name, d.key_kind, c.column_key, c.label, c.kind
       FROM tableau_columns c JOIN tableau_feeds d ON d.id = c.feed_id
       WHERE c.show_reports = 1 ORDER BY d.name COLLATE NOCASE, c.position`,
    )
    .all() as KeptColumn[];
  const safe = columns.filter(
    (item) => UUID.test(item.feed_id) && COLUMN_KEY.test(item.column_key),
  );
  return safe.map((column) => {
    const shared = safe.filter((other) => other.label === column.label).length > 1;
    const label = shared ? `${column.label} (${column.feed_name})` : column.label;
    return {
      key: `${TABLEAU_KEY_PREFIX}${column.feed_id}:${column.column_key}`,
      label: `Tableau: ${label}`,
      sql: valueSql(column),
      type: TYPE_OF[column.kind] ?? 'text',
    };
  });
}

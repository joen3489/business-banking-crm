import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../../auth/scope.ts';

/** Where an audit row sits: the same write stamps the deal's row and the tasks it opened. */
export const writeKey = (row: { at: string; command: string }): string =>
  `${row.at}|${row.command}`;

/**
 * "Opened task: Order the appraisal" for each stage task a write opened on the deal, keyed by
 * that write, so the deal's Changes card shows them under the stage move. The caller has already
 * checked the viewer can see the deal.
 */
export function openedTaskLines(db: DatabaseSync, dealId: string): Map<string, string[]> {
  const rows = db
    .prepare(
      `SELECT l.at, l.command, json_extract(l.after_json, '$.title') AS title
       FROM audit_log l
       WHERE l.record_type = 'task' AND l.before_json IS NULL AND l.record_id IN (
         SELECT ${SIGHT_CHECKED} t.id FROM tasks t
         WHERE t.deal_id = ? AND t.system_key LIKE 'stage:%')
       ORDER BY l.id`,
    )
    .all(dealId) as { at: string; command: string; title: string }[];
  const lines = new Map<string, string[]>();
  for (const row of rows) {
    const key = writeKey(row);
    lines.set(key, [...(lines.get(key) ?? []), `Opened task: ${row.title}`]);
  }
  return lines;
}

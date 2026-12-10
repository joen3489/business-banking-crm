import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { MAPPINGS } from '../import/mappings.ts';

const MARKER = '[redacted]';

/** The stored-message column that holds each redactable text of an email activity. */
const MESSAGE_COLUMN: Record<string, string> = { subject: 'subject', body: 'body_text' };

/** Redacts the same text in the stored mail message behind an email activity, if it has one. */
export function redactStoredMessage(db: DatabaseSync, activityId: string, field: string): void {
  const column = MESSAGE_COLUMN[field];
  if (!column) {
    return;
  }
  db.prepare(
    `UPDATE mail_messages SET ${column} = ?
     WHERE id IN (SELECT ${SIGHT_CHECKED} mail_message_id FROM activities WHERE id = ?)`,
  ).run(MARKER, activityId);
}

function camelCase(column: string): string {
  return column.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

/** The CSV headers that fill a column of a record type, across every import mapping. */
export function importHeadersOf(recordType: string, column: string): string[] {
  const field = camelCase(column);
  return Object.values(MAPPINGS)
    .filter((mapping) => mapping.recordType === recordType)
    .flatMap((mapping) => mapping.columns.filter((item) => item.field === field))
    .map((item) => item.header);
}

type SourceRow = { id: string; payload: string };

/**
 * Replaces the value of the given CSV headers (compared without case) in the payload of every
 * source record linked to the record; returns how many payloads changed.
 */
export function redactSourcePayloads(
  db: DatabaseSync,
  recordType: string,
  recordId: string,
  headers: readonly string[],
): number {
  const wanted = new Set(headers.map((header) => header.trim().toLowerCase()));
  if (wanted.size === 0) {
    return 0;
  }
  const rows = db
    .prepare('SELECT id, payload FROM source_records WHERE record_type = ? AND record_id = ?')
    .all(recordType, recordId) as SourceRow[];
  const update = db.prepare('UPDATE source_records SET payload = ? WHERE id = ?');
  let changed = 0;
  for (const row of rows) {
    const cells = JSON.parse(row.payload) as Record<string, unknown>;
    let touched = false;
    for (const [header, value] of Object.entries(cells)) {
      if (wanted.has(header.trim().toLowerCase()) && value !== '' && value !== MARKER) {
        cells[header] = MARKER;
        touched = true;
      }
    }
    if (touched) {
      update.run(JSON.stringify(cells), row.id);
      changed += 1;
    }
  }
  return changed;
}

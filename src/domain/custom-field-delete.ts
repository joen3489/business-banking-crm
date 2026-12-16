import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import type { CustomField } from './custom-fields.ts';
import { requiringStage } from './stage-rules.ts';

function used(db: DatabaseSync, sql: string, ...params: string[]): boolean {
  return db.prepare(sql).get(...params) !== undefined;
}

/**
 * Why a field cannot be deleted, in a sentence, or undefined when nothing uses it: no record holds
 * a value, and no saved report, saved view or stage rule names it.
 */
export function deleteBlocker(db: DatabaseSync, field: CustomField): string | undefined {
  // Only whether any value exists is asked, never which record holds it.
  if (
    used(db, `SELECT ${SIGHT_CHECKED} 1 FROM custom_values WHERE field_id = ? LIMIT 1`, field.id)
  ) {
    return 'Records hold values for it.';
  }
  const reports =
    'SELECT 1 FROM saved_reports WHERE archived_at IS NULL AND instr(definition, ?) > 0';
  if (used(db, reports, `custom:${field.id}`)) {
    return 'A saved report uses it.';
  }
  const views = 'SELECT 1 FROM saved_views WHERE archived_at IS NULL AND instr(query, ?) > 0';
  if (used(db, views, `cf_${field.id}`)) {
    return 'A saved view filters on it.';
  }
  const stage = requiringStage(db, `custom:${field.id}`);
  return stage ? `${stage} requires it.` : undefined;
}

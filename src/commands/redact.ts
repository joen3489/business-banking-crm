import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { auditKey, customFieldById, isCustomObject } from '../domain/custom-fields.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { importHeadersOf, redactSourcePayloads, redactStoredMessage } from './redact-reach.ts';
import { ADMIN_ONLY, idField, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

export const REDACTED = '[redacted]';

/** The text fields an administrator can redact, by record type. */
export const REDACTABLE: Record<string, { table: string; fields: readonly string[] }> = {
  activity: { table: 'activities', fields: ['subject', 'body'] },
  task: { table: 'tasks', fields: ['title', 'notes'] },
  deal: { table: 'deals', fields: ['name', 'lost_detail'] },
  company: { table: 'companies', fields: ['notes', 'dba_name'] },
  contact: { table: 'contacts', fields: ['notes', 'title'] },
  loan: { table: 'loans', fields: ['notes', 'collateral'] },
};
/** For `custom_value`, `recordId` is the record that holds the value and `field` the custom field id. */
export const REDACTABLE_TYPES = [...Object.keys(REDACTABLE), 'custom_value'] as const;

const inputSchema = z.strictObject({
  recordType: z.enum(REDACTABLE_TYPES),
  recordId: idField,
  field: idField,
  reason: z.string().trim().min(1, 'Enter a reason').max(500),
});
type Input = z.infer<typeof inputSchema>;

type Target = { auditType: string; auditKey: string; apply: () => void };

function plainTarget(db: DatabaseSync, input: Input, now: string): Target {
  const spec = REDACTABLE[input.recordType]!;
  if (!spec.fields.includes(input.field)) {
    throw new AppError(400, `That field cannot be redacted. Choose ${spec.fields.join(' or ')}.`);
  }
  requireRow<Row>(db, spec.table, input.recordId, 'Record');
  return {
    auditType: input.recordType,
    auditKey: input.field,
    apply: () => {
      updateRow(db, spec.table, input.recordId, now, { [input.field]: REDACTED });
      if (input.recordType === 'activity') {
        redactStoredMessage(db, input.recordId, input.field);
      }
      const headers = importHeadersOf(input.recordType, input.field);
      redactSourcePayloads(db, input.recordType, input.recordId, headers);
    },
  };
}

function customTarget(db: DatabaseSync, input: Input, now: string): Target {
  const held = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} object FROM custom_values WHERE field_id = ? AND record_id = ?`,
    )
    .get(input.field, input.recordId) as { object: string } | undefined;
  if (!held || !isCustomObject(held.object)) {
    throw new AppError(404, 'Custom value not found');
  }
  const field = customFieldById(db, input.field);
  const keepsText = field?.kind === 'text' || field?.kind === 'long_text';
  return {
    auditType: held.object,
    auditKey: auditKey(input.field),
    apply: () => {
      // A number, date, choice or person cannot hold the marker text: clearing deletes the row,
      // which every custom value reader treats as an empty value.
      const statement = keepsText
        ? `UPDATE custom_values ${SIGHT_CHECKED} SET value = ?, version = version + 1, updated_at = ?
           WHERE field_id = ? AND record_id = ?`
        : `DELETE FROM custom_values ${SIGHT_CHECKED} WHERE field_id = ? AND record_id = ?`;
      const values = keepsText ? [REDACTED, now] : [];
      db.prepare(statement).run(...values, input.field, input.recordId);
      const headers = field ? [field.label, field.key] : [];
      redactSourcePayloads(db, held.object, input.recordId, headers);
    },
  };
}

type AuditImages = { id: number; before_json: string | null; after_json: string | null };

function redactedImage(json: string | null, key: string): string | null {
  if (!json) {
    return json;
  }
  const image = JSON.parse(json) as Record<string, unknown>;
  if (image[key] === null || image[key] === undefined) {
    return json;
  }
  return JSON.stringify({ ...image, [key]: REDACTED });
}

/** Rewrites the field in every audit image of the record; returns how many entries changed. */
function redactAuditImages(db: DatabaseSync, type: string, recordId: string, key: string): number {
  const rows = db
    .prepare(
      'SELECT id, before_json, after_json FROM audit_log WHERE record_type = ? AND record_id = ?',
    )
    .all(type, recordId) as AuditImages[];
  const update = db.prepare('UPDATE audit_log SET before_json = ?, after_json = ? WHERE id = ?');
  let changed = 0;
  for (const row of rows) {
    const before = redactedImage(row.before_json, key);
    const after = redactedImage(row.after_json, key);
    if (before !== row.before_json || after !== row.after_json) {
      update.run(before, after, row.id);
      changed += 1;
    }
  }
  return changed;
}

const redact = defineCommand({
  schema: inputSchema,
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    const target =
      input.recordType === 'custom_value'
        ? customTarget(db, input, now)
        : plainTarget(db, input, now);
    const marker = db
      .prepare(
        `INSERT INTO audit_redactions (at, actor_id, record_type, record_id, field, reason)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(now, actor.id, target.auditType, input.recordId, target.auditKey, input.reason);
    target.apply();
    const entries = redactAuditImages(db, target.auditType, input.recordId, target.auditKey);
    db.prepare('UPDATE audit_redactions SET applied = 1 WHERE id = ?').run(marker.lastInsertRowid);
    // The entry names the field and the reason, never the removed text.
    return {
      recordType: target.auditType,
      recordId: input.recordId,
      before: { redacted: null },
      after: { redacted: input.field, reason: input.reason, auditEntriesRewritten: entries },
      result: { id: input.recordId, entries },
    };
  },
});

export const redactionCommands: CommandRegistry = { 'record.redact': redact };

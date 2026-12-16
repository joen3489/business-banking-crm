import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { accessReviewPeople } from '../domain/access-review.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, optionalText, reload, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

export const RETENTION_ACTOR: Actor = {
  id: 'system:retention',
  name: 'Retention housekeeping',
  role: 'admin',
};

/** A period in months, or null for "Keep until deleted by IT". */
const months = (min: number) => z.number().int().min(min).max(600).nullable();

export const retentionUpdate = defineCommand({
  schema: z.strictObject({
    id: z.literal('main'),
    auditLogMonths: months(12),
    activitiesMonths: months(1),
    loggedMailMonths: months(1),
    recordViewsUntilIt: z.boolean(),
  }),
  roles: ADMIN_ONLY,
  currentVersion: (db) =>
    (
      db.prepare("SELECT version FROM retention_schedule WHERE id = 'main'").get() as
        Row | undefined
    )?.version,
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'retention_schedule', 'main', 'Retention schedule');
    updateRow(db, 'retention_schedule', 'main', now, {
      audit_log_months: input.auditLogMonths,
      activities_months: input.activitiesMonths,
      logged_mail_months: input.loggedMailMonths,
      record_views_until_it: input.recordViewsUntilIt ? 1 : 0,
    });
    return reload(db, 'retention_schedule', 'retention_schedule', 'main', before);
  },
});

/**
 * Daily housekeeping: empties the stored body of logged mail sent before the cutoff, and the excerpt
 * on its timeline entry. The subject, people and the entry itself stay.
 */
export const retentionClearMailBodies = defineCommand({
  schema: z.strictObject({ before: z.iso.datetime() }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now, sight }) => {
    const due = `SELECT id FROM mail_messages
      WHERE body_deleted_at IS NULL AND sent_at < ? AND body_text <> ''`;
    db.prepare(
      `UPDATE activities AS a SET body = NULL, version = version + 1, updated_at = ?
       WHERE a.mail_message_id IN (${due}) AND ${visibleSql(sight, 'activities', 'a')}`,
    ).run(now, input.before);
    const cleared = Number(
      db
        .prepare(
          `UPDATE mail_messages SET body_text = '', body_deleted_at = ? WHERE id IN (${due})`,
        )
        .run(now, input.before).changes,
    );
    return {
      recordType: 'mail_message',
      recordId: 'retention',
      before: null,
      after: { cleared, sentBefore: input.before },
      result: { id: 'retention', version: 1, cleared },
    };
  },
});

/** An admin's sign-off that they reviewed who has access. The audit row is the evidence. */
export const accessReviewMark = defineCommand({
  schema: z.strictObject({ note: optionalText(1000) }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    const id = randomUUID();
    const people = accessReviewPeople(db, now);
    const inactive = people.filter((person) => person.inactive).length;
    return {
      recordType: 'access_review',
      recordId: id,
      before: null,
      after: { reviewedBy: actor.name, note: input.note, people: people.length, inactive },
      result: { id, version: 1 },
    };
  },
});

export const retentionCommands: CommandRegistry = {
  'retention.update': retentionUpdate,
  'retention.clearMailBodies': retentionClearMailBodies,
  'accessReview.mark': accessReviewMark,
};

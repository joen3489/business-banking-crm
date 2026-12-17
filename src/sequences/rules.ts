import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT, loadSight } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import type { Row } from '../commands/shared.ts';
import { loadExclusions, isExcluded } from '../mail/match.ts';

export const STOP_LABELS = {
  replied: 'replied',
  bounced: 'bounced',
  meeting: 'meeting booked',
  unenrolled: 'unenrolled',
  sensitive: 'account or identity numbers in the message',
  contact_archived: 'contact archived',
  do_not_email: 'contact is marked Do not email',
  no_email: 'no usable email address',
  send_failed: 'send failed',
} as const;

export type StopReason = keyof typeof STOP_LABELS;

export const PAUSE_LABELS = {
  manual: 'Paused',
  review_send: 'Check Sent Items: a send may not have finished',
  merge_field: 'A merge field has no value for this contact',
  sender_unavailable: 'Outlook sending is not available: reconnect Outlook',
} as const;

export type PauseReason = keyof typeof PAUSE_LABELS;

export type EnrollmentRow = Row & {
  sequence_id: string;
  contact_id: string;
  email: string;
  enrolled_by: string;
  deal_id: string | null;
  company_id: string | null;
  status: 'active' | 'completed' | 'stopped' | 'paused';
  stop_reason: StopReason | null;
  pause_reason: PauseReason | null;
  current_step: number;
  next_send_at: string | null;
  started_at: string;
  ended_at: string | null;
  unit_id: string;
};

export type StepRow = Row & {
  sequence_id: string;
  position: number;
  delay_business_days: number;
  template_id: string;
  stop_on_reply: number;
};

function contactHasAddress(db: DatabaseSync, enrollment: EnrollmentRow): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM contact_methods
         WHERE contact_id = ? AND kind = 'email' AND value_normalized = ?`,
      )
      .get(enrollment.contact_id, enrollment.email) !== undefined
  );
}

/** The address is flagged as bouncing on the contact. */
function isBouncing(db: DatabaseSync, enrollment: EnrollmentRow): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM contact_methods
         WHERE contact_id = ? AND kind = 'email' AND value_normalized = ? AND bounced_at IS NOT NULL`,
      )
      .get(enrollment.contact_id, enrollment.email) !== undefined
  );
}

/** A stored message from the contact's address after the enrollment began; unlinking its activity does not hide it. */
function hasReplied(db: DatabaseSync, enrollment: EnrollmentRow): boolean {
  // Mail from the contact counts whichever team's activity it became.
  const anyTeam = visibleSql(SYSTEM_SIGHT, 'activities', 'a');
  return (
    db
      .prepare(
        `SELECT 1 FROM mail_messages m
         WHERE lower(m.from_address) = ? AND m.sent_at > ? AND m.auto_reply = 0
           AND (EXISTS (SELECT 1 FROM mail_sightings s WHERE s.message_id = m.id)
                OR EXISTS (SELECT 1 FROM activities a WHERE ${anyTeam} AND a.mail_message_id = m.id))`,
      )
      .get(enrollment.email, enrollment.started_at) !== undefined
  );
}

/** What the sender sees: another team's meeting with the same contact never ends their enrollment. */
function senderSight(db: DatabaseSync, userId: string): Sight {
  const row = db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as
    { role: Actor['role'] } | undefined;
  return loadSight(db, { id: userId, name: '', role: row?.role ?? 'analyst' });
}

/** A meeting activity with the contact, in the sender's sight, made after the enrollment began. */
function hasMeeting(db: DatabaseSync, enrollment: EnrollmentRow): boolean {
  const seen = visibleSql(senderSight(db, enrollment.enrolled_by), 'activities', 'a');
  return (
    db
      .prepare(
        `SELECT 1 FROM activities a JOIN activity_links l ON l.activity_id = a.id
         WHERE ${seen} AND l.contact_id = ? AND a.kind = 'meeting' AND a.hidden_at IS NULL
           AND a.created_at > ?`,
      )
      .get(enrollment.contact_id, enrollment.started_at) !== undefined
  );
}

/** The contact asked not to be emailed. */
export function isDoNotEmail(db: DatabaseSync, contactId: string): boolean {
  return (
    db
      .prepare('SELECT 1 FROM contacts WHERE id = ? AND do_not_email_at IS NOT NULL')
      .get(contactId) !== undefined
  );
}

function isArchived(db: DatabaseSync, contactId: string): boolean {
  const row = db.prepare('SELECT archived_at FROM contacts WHERE id = ?').get(contactId) as
    { archived_at: string | null } | undefined;
  return !row || row.archived_at !== null;
}

/**
 * Why this enrollment must not send its next step, or null. Checked before every send and by the
 * sweep after each sync. `stopOnReply` is the next step's setting.
 */
export function stopReasonFor(
  db: DatabaseSync,
  enrollment: EnrollmentRow,
  stopOnReply: boolean,
): StopReason | null {
  if (isArchived(db, enrollment.contact_id)) {
    return 'contact_archived';
  }
  if (isDoNotEmail(db, enrollment.contact_id)) {
    return 'do_not_email';
  }
  const excluded = isExcluded(loadExclusions(db, enrollment.enrolled_by), [enrollment.email]);
  if (excluded || !contactHasAddress(db, enrollment)) {
    return 'no_email';
  }
  if (isBouncing(db, enrollment)) {
    return 'bounced';
  }
  if (hasMeeting(db, enrollment)) {
    return 'meeting';
  }
  return stopOnReply && hasReplied(db, enrollment) ? 'replied' : null;
}

/** The step an enrollment sends next, or undefined once the sequence is finished. */
export function nextStepOf(db: DatabaseSync, enrollment: EnrollmentRow): StepRow | undefined {
  return db
    .prepare(`SELECT ${SIGHT_CHECKED} * FROM sequence_steps WHERE sequence_id = ? AND position = ?`)
    .get(enrollment.sequence_id, enrollment.current_step) as StepRow | undefined;
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { STOP_LABELS } from '../sequences/rules.ts';
import type { EnrollmentRow, StopReason } from '../sequences/rules.ts';
import { insertActivity, linkAudit } from './activity-store.ts';
import type { HandlerOutcome } from './gateway.ts';
import { isManager } from './sequences.ts';
import type { SequenceRow } from './sequences.ts';
import { reload, requireRow, updateRow } from './shared.ts';

/** The actor the sequence runner uses for sweeps and bookkeeping; sends are logged as the banker. */
export const SEQUENCE_ACTOR: Actor = {
  id: 'system:sequences',
  name: 'Sequences',
  role: 'admin',
  via: 'system:sequences',
};

const TABLE = 'sequence_enrollments';

/** A banker manages their own enrollments; managers and admins all. A personal sequence's belong to its owner alone. */
export function ownEnrollment(db: DatabaseSync, actor: Actor, id: string): EnrollmentRow {
  const row = requireRow<EnrollmentRow>(db, TABLE, id, 'Enrollment');
  const sequence = requireRow<SequenceRow>(db, 'sequences', row.sequence_id, 'Sequence');
  const system = actor.id === SEQUENCE_ACTOR.id;
  const hiddenPersonal =
    sequence.scope === 'personal' && sequence.owner_user_id !== actor.id && !system;
  const hiddenOther = row.enrolled_by !== actor.id && !isManager(actor) && !system;
  if (hiddenPersonal || hiddenOther) {
    throw new AppError(404, 'Enrollment not found');
  }
  return row;
}

/** Ends an enrollment with a reason and leaves "Sequence stopped: <reason>" on the contact's timeline. */
export function stopEnrollment(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  before: EnrollmentRow,
  reason: StopReason,
): HandlerOutcome {
  if (before.status === 'completed' || before.status === 'stopped') {
    throw new AppError(409, 'This enrollment has already ended');
  }
  updateRow(db, TABLE, before.id, now, {
    status: 'stopped',
    stop_reason: reason,
    pause_reason: null,
    next_send_at: null,
    ended_at: now,
  });
  const sequence = requireRow<SequenceRow>(db, 'sequences', before.sequence_id, 'Sequence');
  const activityId = insertActivity(db, actor, now, {
    kind: 'note',
    subject: `Sequence stopped: ${STOP_LABELS[reason]}`,
    body: `${sequence.name}. ${before.current_step - 1} step(s) sent.`,
    linkSource: 'system',
    unitId: before.unit_id,
    targets: { contactId: before.contact_id, dealId: before.deal_id },
  });
  const outcome = reload(db, TABLE, 'sequence_enrollment', before.id, before);
  return { ...outcome, related: linkAudit(db, activityId) };
}

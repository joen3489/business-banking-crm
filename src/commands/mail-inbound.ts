import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import type { BouncedSend } from '../sequences/inbound.ts';
import type { EnrollmentRow } from '../sequences/rules.ts';
import type { AuditEntry } from './gateway.ts';
import { stopEnrollment } from './sequence-store.ts';
import { requireRow, updateRow } from './shared.ts';

type Recording = { db: DatabaseSync; actor: Actor; now: string; related: AuditEntry[] };

type MethodHit = { id: string; version: number };

/** Flags the contact's copies of the address as bouncing; the contact page shows a warning. */
function flagAddress(context: Recording, hit: BouncedSend): void {
  const { db, now, related } = context;
  const methods = db
    .prepare(
      `SELECT id, version FROM contact_methods
       WHERE contact_id = ? AND kind = 'email' AND value_normalized = ? AND bounced_at IS NULL`,
    )
    .all(hit.contactId, hit.email) as MethodHit[];
  for (const method of methods) {
    updateRow(db, 'contact_methods', method.id, now, { bounced_at: now });
    related.push({
      recordType: 'contact_method',
      recordId: method.id,
      before: { id: method.id, version: method.version, bounced_at: null },
      after: { id: method.id, version: method.version + 1, bounced_at: now },
    });
  }
}

/**
 * A non-delivery report for a sequence send: flags the address and stops the enrollment as
 * bounced. The report itself is not stored; only the stop entry on the contact's timeline is.
 */
export function recordBounce(context: Recording, hit: BouncedSend): void {
  flagAddress(context, hit);
  if (!hit.open) {
    return;
  }
  const { db, actor, now, related } = context;
  const enrollment = requireRow<EnrollmentRow>(
    db,
    'sequence_enrollments',
    hit.enrollmentId,
    'Enrollment',
  );
  const stopped = stopEnrollment(db, actor, now, enrollment, 'bounced');
  related.push(
    {
      recordType: stopped.recordType,
      recordId: stopped.recordId,
      before: stopped.before,
      after: stopped.after,
    },
    ...(stopped.related ?? []),
  );
}

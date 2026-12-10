import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { isManager } from '../../commands/sequences.ts';
import type { SequenceRow } from '../../commands/sequences.ts';
import { notReadyReason } from '../../sequences/plan.ts';
import type { EnrollmentRow } from '../../sequences/rules.ts';
import { localInputToUtc } from '../../domain/time-zone.ts';
import { addDays } from '../../domain/key-dates.ts';
import type { Option } from './widgets.ts';

/** Shared sequences in the viewer's sight, and their own personal ones; another banker's never appear. */
export function visibleSequences(
  db: DatabaseSync,
  actor: Actor,
  scope: 'shared' | 'personal',
): SequenceRow[] {
  const where =
    scope === 'shared' ? "scope = 'shared'" : "scope = 'personal' AND owner_user_id = ?";
  const seen = visibleSql(sightOf(db, actor), 'sequences', 'sequences');
  const sql = `SELECT * FROM sequences WHERE ${where} AND ${seen}
    ORDER BY archived_at IS NOT NULL, name COLLATE NOCASE`;
  const rows = db.prepare(sql);
  return (scope === 'shared' ? rows.all() : rows.all(actor.id)) as SequenceRow[];
}

/** Sequences a banker can enroll people in now: not archived, with every step ready. */
export function usableSequences(db: DatabaseSync, actor: Actor): Option[] {
  const rows = [
    ...visibleSequences(db, actor, 'shared'),
    ...visibleSequences(db, actor, 'personal'),
  ];
  return rows
    .filter((row) => !row.archived_at && notReadyReason(db, row.id) === null)
    .map((row) => [row.id, row.scope === 'personal' ? `${row.name} (mine)` : row.name] as const);
}

export type EnrollmentView = EnrollmentRow & {
  contact_name: string;
  sender_name: string;
  sequence_name: string;
  steps_total: number;
  email_bounced: number;
};

/** Enrollments whose own row and whose sequence the viewer may see; hidden ones never appear. */
function viewSelect(actor: Actor, db: DatabaseSync): string {
  const sight = sightOf(db, actor);
  return `SELECT e.*, c.display_name AS contact_name, u.display_name AS sender_name,
    s.name AS sequence_name, s.scope AS sequence_scope, s.owner_user_id AS sequence_owner,
    EXISTS (SELECT 1 FROM contact_methods m WHERE m.contact_id = e.contact_id AND m.kind = 'email'
      AND m.value_normalized = e.email AND m.bounced_at IS NOT NULL) AS email_bounced,
    (SELECT count(*) FROM sequence_steps t WHERE t.sequence_id = e.sequence_id
      AND ${visibleSql(sight, 'sequence_steps', 't')}) AS steps_total
  FROM sequence_enrollments e JOIN contacts c ON c.id = e.contact_id
  JOIN users u ON u.id = e.enrolled_by
  JOIN sequences s ON s.id = e.sequence_id AND ${visibleSql(sight, 'sequences', 's')}
  WHERE ${visibleSql(sight, 'sequence_enrollments', 'e')}`;
}

/** Bankers see only the enrollments they made; managers, admins and analysts see all. */
function ownOnly(actor: Actor): boolean {
  return actor.role === 'banker';
}

export function enrollmentsOfSequence(
  db: DatabaseSync,
  actor: Actor,
  sequenceId: string,
  status: string,
): EnrollmentView[] {
  const clauses = ['e.sequence_id = ?'];
  const params = [sequenceId];
  if (status) {
    clauses.push('e.status = ?');
    params.push(status);
  }
  if (ownOnly(actor)) {
    clauses.push('e.enrolled_by = ?');
    params.push(actor.id);
  }
  const sql = `${viewSelect(actor, db)} AND ${clauses.join(' AND ')}
    ORDER BY e.started_at DESC, e.id`;
  return db.prepare(sql).all(...params) as EnrollmentView[];
}

/** The sequences a contact is or was in, as far as the viewer may see them. */
export function enrollmentsOfContact(
  db: DatabaseSync,
  actor: Actor,
  contactId: string,
): EnrollmentView[] {
  const rows = db
    .prepare(`${viewSelect(actor, db)} AND e.contact_id = ? ORDER BY e.started_at DESC, e.id`)
    .all(contactId) as (EnrollmentView & {
    sequence_scope: string;
    sequence_owner: string | null;
  })[];
  return rows.filter((row) => {
    const hidden = row.sequence_scope === 'personal' && row.sequence_owner !== actor.id;
    return !hidden && (!ownOnly(actor) || row.enrolled_by === actor.id || isManager(actor));
  });
}

/** How many of the banker's enrollments are due to send by the end of today (local). */
export function dueTodayCount(db: DatabaseSync, actor: Actor, today: string): number {
  const end = localInputToUtc(`${addDays(today, 1)}T00:00`);
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM sequence_enrollments
       WHERE enrolled_by = ? AND status = 'active' AND next_send_at < ?
         AND ${visibleSql(sightOf(db, actor), 'sequence_enrollments', 'sequence_enrollments')}`,
    )
    .get(actor.id, end) as { n: number };
  return row.n;
}

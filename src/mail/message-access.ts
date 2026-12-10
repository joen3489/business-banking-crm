import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';

/**
 * Whether the actor's own mailbox holds the logged email (they saw it in a connected mailbox, or
 * sent it from the CRM). Another banker's mailbox never qualifies, in any team. This is the one
 * rule that widens sight: the email is the actor's own, whatever unit it sits in.
 */
export function ownsLoggedEmail(db: DatabaseSync, actorId: string, activityId: string): boolean {
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} 1 FROM activities a
       WHERE a.id = ? AND (a.created_by = ?
         OR EXISTS (SELECT 1 FROM mail_sightings s
                    JOIN mail_connections c ON c.id = s.connection_id
                    WHERE s.message_id = a.mail_message_id AND c.user_id = ?))`,
    )
    .get(activityId, actorId, actorId);
  return row !== undefined;
}

/** Who may open a stored message: the mailbox owner and admins. Everyone else is told it is not there. */
export function mayViewStoredMessage(db: DatabaseSync, actor: Actor, activityId: string): boolean {
  return actor.role === 'admin' || ownsLoggedEmail(db, actor.id, activityId);
}

type OwnerColumn = { table: string; column: string; owner: string; scoped: boolean };
const OWNED: OwnerColumn[] = [
  { table: 'companies', column: 'company_id', owner: 'owner_id', scoped: false },
  { table: 'contacts', column: 'contact_id', owner: 'owner_id', scoped: false },
  { table: 'deals', column: 'deal_id', owner: 'owner_id', scoped: true },
  { table: 'loans', column: 'loan_id', owner: 'officer_id', scoped: true },
];

/**
 * Whether the actor is the owner of the record a link points at, and can see it. A loan's owner is
 * its loan officer.
 */
export function ownsLinkedRecord(
  db: DatabaseSync,
  actorId: string,
  link: Record<string, string | null>,
  sight?: Sight,
): boolean {
  const owned = OWNED.find(({ column }) => link[column]);
  if (!owned) {
    return false;
  }
  const seen = owned.scoped && sight ? `AND ${visibleSql(sight, owned.table, 'r')}` : '';
  const row = db
    .prepare(`SELECT 1 FROM ${owned.table} r WHERE r.id = ? AND r.${owned.owner} = ? ${seen}`)
    .get(link[owned.column], actorId);
  return row !== undefined;
}

/** Whether every deal or loan the link points at is one the sight can see (company and contact links always are). */
export function isLinkVisible(
  db: DatabaseSync,
  sight: Sight,
  link: Record<string, string | null>,
): boolean {
  const scoped = OWNED.find(({ column, scoped: isScoped }) => isScoped && link[column]);
  if (!scoped) {
    return true;
  }
  const row = db
    .prepare(
      `SELECT 1 FROM ${scoped.table} r WHERE r.id = ? AND ${visibleSql(sight, scoped.table, 'r')}`,
    )
    .get(link[scoped.column]);
  return row !== undefined;
}

/** Who may unlink a logged email from a record: admins, the mailbox owner and the record's owner. */
export function mayUnlinkEmail(
  db: DatabaseSync,
  actor: Actor,
  activityId: string,
  link: Record<string, string | null>,
): boolean {
  return (
    actor.role === 'admin' ||
    ownsLoggedEmail(db, actor.id, activityId) ||
    ownsLinkedRecord(db, actor.id, link, sightOf(db, actor))
  );
}

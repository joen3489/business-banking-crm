import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';

/**
 * Whether the actor's own mailbox holds the logged email (they saw it in a connected mailbox, or
 * sent it from the CRM). Another banker's mailbox never qualifies.
 */
export function ownsLoggedEmail(db: DatabaseSync, actorId: string, activityId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM activities a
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

type OwnerColumn = { table: string; column: string; owner: string };
const OWNED: OwnerColumn[] = [
  { table: 'companies', column: 'company_id', owner: 'owner_id' },
  { table: 'contacts', column: 'contact_id', owner: 'owner_id' },
  { table: 'deals', column: 'deal_id', owner: 'owner_id' },
  { table: 'loans', column: 'loan_id', owner: 'officer_id' },
];

/** Whether the actor is the owner of the record a link points at. A loan's owner is its loan officer. */
export function ownsLinkedRecord(
  db: DatabaseSync,
  actorId: string,
  link: Record<string, string | null>,
): boolean {
  const owned = OWNED.find(({ column }) => link[column]);
  if (!owned) {
    return false;
  }
  const row = db
    .prepare(`SELECT 1 FROM ${owned.table} WHERE id = ? AND ${owned.owner} = ?`)
    .get(link[owned.column], actorId);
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
    ownsLinkedRecord(db, actor.id, link)
  );
}

import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import type { AuditEntry } from './gateway.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { insertRow, requireRow } from './shared.ts';
import type { Row, Value } from './shared.ts';

/** The five record types an activity can be linked to, by the input key that names the record. */
export const LINK_KINDS = [
  { key: 'companyId', column: 'company_id', table: 'companies', label: 'Company' },
  { key: 'contactId', column: 'contact_id', table: 'contacts', label: 'Contact' },
  { key: 'dealId', column: 'deal_id', table: 'deals', label: 'Deal' },
  { key: 'loanId', column: 'loan_id', table: 'loans', label: 'Loan' },
  {
    key: 'referralSourceId',
    column: 'referral_source_id',
    table: 'referral_sources',
    label: 'Referral source',
  },
] as const;

export type LinkKey = (typeof LINK_KINDS)[number]['key'];
export type LinkTargets = Partial<Record<LinkKey, string | null>>;
export type LinkSource = 'manual' | 'participant' | 'concept' | 'system';
export type ActivityOrigin = 'manual' | 'outlook' | 'concept' | 'import';

export type NewActivity = {
  kind: string;
  occurredAt?: string | null;
  subject?: string | null;
  body?: string | null;
  direction?: string | null;
  callOutcome?: string | null;
  /** What a call or meeting was for (`src/domain/call-types.ts`). */
  callType?: string | null;
  durationMinutes?: number | null;
  origin?: ActivityOrigin;
  /** How the explicit links were made; links added for the company are always `system`. */
  linkSource?: LinkSource;
  /** For later slices only: the stored message of a logged email, the concept note's deal. */
  mailMessageId?: string | null;
  conceptDealId?: string | null;
  /** The event the person was met at; "Met at <event>" activities carry it. */
  eventId?: string | null;
  /** The team the activity belongs to when the creator's own is wrong (mail and calendar sync: the mailbox owner's). */
  unitId?: string | null;
  targets: LinkTargets;
};

type LinkRow = { id: string; activity_id: string };

function kindOf(key: LinkKey) {
  return LINK_KINDS.find((entry) => entry.key === key)!;
}

export function explicitTargets(targets: LinkTargets): [LinkKey, string][] {
  return LINK_KINDS.flatMap(({ key }) =>
    targets[key] ? [[key, targets[key]] as [LinkKey, string]] : [],
  );
}

/**
 * Links an activity to one record. Returns the new link's id, or null when the activity already
 * has that link. The record must exist (404 otherwise).
 */
export function linkActivity(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  activityId: string,
  key: LinkKey,
  recordId: string,
  source: LinkSource,
): string | null {
  const { column, table, label } = kindOf(key);
  requireRow<Row>(db, table, recordId, label);
  const existing = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} 1 FROM activity_links WHERE activity_id = ? AND ${column} = ?`,
    )
    .get(activityId, recordId);
  if (existing) {
    return null;
  }
  const id = randomUUID();
  db.prepare(
    `${SIGHT_CHECKED} INSERT INTO activity_links (id, activity_id, ${column}, link_source, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, activityId, recordId, source, actor.id, now);
  return id;
}

/** The companies a link implies: a deal's company, or the one company a contact now works at. */
function impliedCompanies(db: DatabaseSync, key: LinkKey, recordId: string): string[] {
  if (key === 'dealId') {
    const deal = db
      .prepare(`SELECT ${SIGHT_CHECKED} company_id FROM deals WHERE id = ?`)
      .get(recordId) as { company_id: string } | undefined;
    return deal ? [deal.company_id] : [];
  }
  if (key !== 'contactId') {
    return [];
  }
  const rows = db
    .prepare(
      'SELECT DISTINCT company_id FROM company_contacts WHERE contact_id = ? AND ended_on IS NULL',
    )
    .all(recordId) as { company_id: string }[];
  return rows.length === 1 ? [rows[0]!.company_id] : [];
}

/** Adds the `system` company links a new link implies. Returns the ids of the links it added. */
export function linkImplied(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  activityId: string,
  key: LinkKey,
  recordId: string,
): string[] {
  const added: string[] = [];
  for (const companyId of impliedCompanies(db, key, recordId)) {
    const id = linkActivity(db, actor, now, activityId, 'companyId', companyId, 'system');
    if (id) {
      added.push(id);
    }
  }
  return added;
}

function activityValues(actor: Actor, now: string, input: NewActivity): Record<string, Value> {
  return {
    kind: input.kind,
    occurred_at: input.occurredAt || now,
    subject: input.subject || null,
    body: input.body || null,
    direction: input.direction || null,
    call_outcome: input.callOutcome || null,
    duration_minutes: input.durationMinutes ?? null,
    origin: input.origin || 'manual',
    mail_message_id: input.mailMessageId || null,
    concept_deal_id: input.conceptDealId || null,
    created_by: actor.id,
  };
}

/**
 * Creates an activity and its links; the single place that writes `activities`. Other slices call
 * it from inside their own command handler (inside the gateway's transaction). It refuses an
 * activity with no link. Returns the new activity's id.
 */
export function insertActivity(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  input: NewActivity,
): string {
  const explicit = explicitTargets(input.targets);
  if (!explicit.length) {
    throw new AppError(400, 'Link the activity to at least one record');
  }
  if (input.eventId) {
    requireRow<Row>(db, 'events', input.eventId, 'Event');
  }
  const values = {
    ...activityValues(actor, now, input),
    call_type: input.callType ?? null,
    unit_id: input.unitId ?? null,
    event_id: input.eventId || null,
  };
  const id = insertRow(db, 'activities', now, values);
  for (const [key, recordId] of explicit) {
    linkActivity(db, actor, now, id, key, recordId, input.linkSource ?? 'manual');
  }
  for (const [key, recordId] of explicit) {
    linkImplied(db, actor, now, id, key, recordId);
  }
  return id;
}

/** An audit entry for each link row of an activity, for a handler's `related`. */
export function linkAudit(db: DatabaseSync, activityId: string): AuditEntry[] {
  const rows = db
    .prepare(`SELECT ${SIGHT_CHECKED} * FROM activity_links WHERE activity_id = ? ORDER BY rowid`)
    .all(activityId) as LinkRow[];
  return rows.map((row) => ({
    recordType: 'activity_link',
    recordId: row.id,
    before: null,
    after: row,
  }));
}

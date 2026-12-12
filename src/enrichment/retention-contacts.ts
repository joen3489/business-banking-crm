import type { DatabaseSync } from 'node:sqlite';
import { isScoped, visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';

export const IDLE_CONTACT_REASON =
  'Found by Apollo; nobody acted on it within the retention period';

/**
 * Every column that points at a contact, where a row means a person did something with it: a task, a
 * deal, a loan guarantee, a referral source, a membership, a vendor order, a sequence, a logged
 * activity, a list or a merge into it. The retention rule below is a NOT EXISTS over each of them, and a test reads
 * the schema's foreign keys so a new table that points at contacts cannot be forgotten.
 */
export const CONTACT_ACTED_ON: readonly (readonly [table: string, column: string])[] = [
  ['activity_links', 'contact_id'],
  ['deal_contacts', 'contact_id'],
  ['deals', 'primary_contact_id'],
  ['loan_guarantors', 'contact_id'],
  ['memberships', 'contact_id'],
  ['prospect_entries', 'contact_id'],
  ['referral_sources', 'contact_id'],
  ['sequence_enrollments', 'contact_id'],
  ['tasks', 'contact_id'],
  ['deal_vendors', 'contact_id'],
  // A person merged another contact into this one.
  ['contacts', 'merged_into_id'],
];

/** Tables that point at a contact but are not an act on it, each with the reason (or its own rule). */
export const CONTACT_LINKS_NOT_ACTS: Record<string, string> = {
  contact_methods: "the contact's own details; a later edit shows in the row's version",
  company_contacts: "the link the lookup made; a later edit shows in the row's version",
  contact_possible_matches: 'provider data, removed with the rest by the same sweep',
};

/** A system sweep: whatever team's work holds the contact counts as acting on it. */
function noRowFor(table: string, column: string): string {
  const seen = isScoped(table) ? ` AND ${visibleSql(SYSTEM_SIGHT, table, 'x')}` : '';
  return `NOT EXISTS (SELECT 1 FROM ${table} x WHERE x.${column} = contacts.id${seen})`;
}

const CUSTOM_VALUE = `NOT EXISTS (SELECT 1 FROM custom_values x
  WHERE x.object = 'contact' AND x.record_id = contacts.id AND ${visibleSql(SYSTEM_SIGHT, 'custom_values', 'x')})`;

/** A deal role the contact once held counts even after it was removed; so does any edit by a person. */
const AUDITED = `NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.record_type = 'deal_contact'
    AND instr(a.record_id, '/' || contacts.id || '/') > 0)
  AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.record_type = 'contact'
    AND a.record_id = contacts.id AND a.actor_id NOT LIKE 'system:%')`;

const OWN_EDITS = `NOT EXISTS (SELECT 1 FROM contact_methods m
    WHERE m.contact_id = contacts.id AND (m.created_at <> contacts.created_at OR m.version > 1))
  AND NOT EXISTS (SELECT 1 FROM company_contacts l
    WHERE l.contact_id = contacts.id AND (l.created_at <> contacts.created_at OR l.version > 1))`;

/** The rule: an Apollo contact past retention that nobody ever marked met, gave a purpose or acted on. */
export function idleApolloContactSql(): string {
  const rows = CONTACT_ACTED_ON.map(([table, column]) => noRowFor(table, column));
  return [
    `found_by = 'apollo' AND archived_at IS NULL AND created_at < ?`,
    'met_at IS NULL AND business_purpose IS NULL AND version = 1',
    ...rows,
    CUSTOM_VALUE,
    AUDITED,
    OWN_EDITS,
  ].join('\n AND ');
}

export type ArchivedContact = { id: string; before: unknown; after: unknown };

/**
 * Archives the idle Apollo contacts and says which, so the sweep command can audit each one. The
 * Possible match notes of the provider go with its other data.
 */
export function expireApolloPeople(db: DatabaseSync, cutoff: string, now: Date): ArchivedContact[] {
  db.prepare(
    `DELETE FROM contact_possible_matches WHERE created_at < ?
     AND lookup_id IN (SELECT id FROM enrichment_lookups WHERE provider = 'apollo')`,
  ).run(cutoff);
  const idle = db
    .prepare(`SELECT id FROM contacts WHERE ${idleApolloContactSql()} ORDER BY created_at, id`)
    .all(cutoff) as { id: string }[];
  const stamp = now.toISOString();
  const archive = db.prepare(
    'UPDATE contacts SET archived_at = ?, updated_at = ?, version = version + 1 WHERE id = ?',
  );
  return idle.map(({ id }) => {
    archive.run(stamp, stamp, id);
    return {
      id,
      before: { archived_at: null },
      after: { archived_at: stamp, reason: IDLE_CONTACT_REASON },
    };
  });
}

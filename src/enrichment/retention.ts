import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import { PROVIDER_IDS } from './types.ts';
import type { ProviderId } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export type Removed = { facts: number; sources: number; batches: number; contacts: number };

/**
 * Apollo people once their licence period is over. The Possible match notes go. A contact stays,
 * because it became CRM data when it was created, unless nobody ever acted on it: never marked met,
 * never given a business purpose, no activity, deal role, list entry, edit or addition by a person.
 * Such a contact is archived. Returns how many were archived.
 */
function expireApolloPeople(db: DatabaseSync, cutoff: string, now: Date): number {
  // A system sweep: whatever team's activity, deal or list holds the contact counts as acting on it.
  const seen = (table: string, alias: string) => visibleSql(SYSTEM_SIGHT, table, alias);
  db.prepare(
    `DELETE FROM contact_possible_matches WHERE created_at < ?
     AND lookup_id IN (SELECT id FROM enrichment_lookups WHERE provider = 'apollo')`,
  ).run(cutoff);
  const archived = db
    .prepare(
      `UPDATE contacts SET archived_at = ?, updated_at = ?, version = version + 1
       WHERE found_by = 'apollo' AND archived_at IS NULL AND created_at < ?
         AND met_at IS NULL AND business_purpose IS NULL AND version = 1
         AND NOT EXISTS (SELECT 1 FROM activity_links a WHERE ${seen('activity_links', 'a')} AND a.contact_id = contacts.id)
         AND NOT EXISTS (SELECT 1 FROM deal_contacts d WHERE ${seen('deal_contacts', 'd')} AND d.contact_id = contacts.id)
         AND NOT EXISTS (SELECT 1 FROM prospect_entries e WHERE ${seen('prospect_entries', 'e')} AND e.contact_id = contacts.id)
         AND NOT EXISTS (SELECT 1 FROM contact_methods m
           WHERE m.contact_id = contacts.id AND (m.created_at <> contacts.created_at OR m.version > 1))
         AND NOT EXISTS (SELECT 1 FROM company_contacts l
           WHERE l.contact_id = contacts.id AND (l.created_at <> contacts.created_at OR l.version > 1))`,
    )
    .run(now.toISOString(), now.toISOString(), cutoff);
  return Number(archived.changes);
}

/**
 * Deletes each provider's data older than its retention: the facts (and Vertical IQ's industry profiles), then the source records no
 * fact still points to, then the import batches of enrichment lookups left with no source record
 * (the finished lookup's log row lets go of its batch and stays). A value a banker accepted lives in
 * the company record, which is untouched.
 */
export function deleteExpired(
  db: DatabaseSync,
  retainDays: Record<ProviderId, number>,
  now: Date,
): Removed {
  const removed: Removed = { facts: 0, sources: 0, batches: 0, contacts: 0 };
  for (const provider of PROVIDER_IDS) {
    const cutoff = new Date(now.getTime() - retainDays[provider] * DAY_MS).toISOString();
    const facts = db
      .prepare('DELETE FROM company_profile_facts WHERE provider = ? AND fetched_at < ?')
      .run(provider, cutoff);
    const industries =
      provider === 'viq'
        ? db.prepare('DELETE FROM industry_profiles WHERE fetched_at < ?').run(cutoff)
        : { changes: 0 };
    const sources = db
      .prepare(
        `DELETE FROM source_records WHERE source_system = ? AND created_at < ?
         AND id NOT IN (SELECT source_record_id FROM company_profile_facts)
         AND id NOT IN (SELECT source_record_id FROM industry_profiles)
         AND id NOT IN (SELECT source_record_id FROM contacts WHERE source_record_id IS NOT NULL)`,
      )
      .run(`enrichment:${provider}`, cutoff);
    removed.facts += Number(facts.changes) + Number(industries.changes);
    if (provider === 'apollo') {
      removed.contacts += expireApolloPeople(db, cutoff, now);
    }
    removed.sources += Number(sources.changes);
  }
  const empty = `SELECT id FROM import_batches WHERE source_dir_name = 'enrichment'
    AND id NOT IN (SELECT batch_id FROM source_records)`;
  db.prepare(`UPDATE enrichment_lookups SET batch_id = NULL WHERE batch_id IN (${empty})`).run();
  const batches = db.prepare(`DELETE FROM import_batches WHERE id IN (${empty})`).run();
  removed.batches = Number(batches.changes);
  return removed;
}

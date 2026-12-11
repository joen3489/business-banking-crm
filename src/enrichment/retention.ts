import type { DatabaseSync } from 'node:sqlite';
import { PROVIDER_IDS } from './types.ts';
import type { ProviderId } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export type Removed = { facts: number; sources: number; batches: number };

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
  const removed: Removed = { facts: 0, sources: 0, batches: 0 };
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
         AND id NOT IN (SELECT source_record_id FROM industry_profiles)`,
      )
      .run(`enrichment:${provider}`, cutoff);
    removed.facts += Number(facts.changes) + Number(industries.changes);
    removed.sources += Number(sources.changes);
  }
  const empty = `SELECT id FROM import_batches WHERE source_dir_name = 'enrichment'
    AND id NOT IN (SELECT batch_id FROM source_records)`;
  db.prepare(`UPDATE enrichment_lookups SET batch_id = NULL WHERE batch_id IN (${empty})`).run();
  const batches = db.prepare(`DELETE FROM import_batches WHERE id IN (${empty})`).run();
  removed.batches = Number(batches.changes);
  return removed;
}

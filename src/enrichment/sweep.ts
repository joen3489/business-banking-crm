import type { DatabaseSync } from 'node:sqlite';
import { PROVIDER_IDS } from './types.ts';
import type { ProviderId } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes each provider's data older than its retention: the facts, then the source records no
 * fact still points to. A value a banker accepted lives in the company record, which is untouched.
 * The lookup log holds only what the credit union sent, so it stays.
 */
export function sweepEnrichment(
  db: DatabaseSync,
  retainDays: Record<ProviderId, number>,
  now = new Date(),
): number {
  let removed = 0;
  for (const provider of PROVIDER_IDS) {
    const cutoff = new Date(now.getTime() - retainDays[provider] * DAY_MS).toISOString();
    const facts = db
      .prepare('DELETE FROM company_profile_facts WHERE provider = ? AND fetched_at < ?')
      .run(provider, cutoff);
    const sources = db
      .prepare(
        `DELETE FROM source_records WHERE source_system = ? AND created_at < ?
         AND id NOT IN (SELECT source_record_id FROM company_profile_facts)`,
      )
      .run(`enrichment:${provider}`, cutoff);
    removed += Number(facts.changes) + Number(sources.changes);
  }
  return removed;
}

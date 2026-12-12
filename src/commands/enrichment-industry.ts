import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { configuredDateOf } from '../dates.ts';
import { currentEnrichment } from '../enrichment/config.ts';
import { monthOf } from '../enrichment/query.ts';
import { OUTLOOKS } from '../enrichment/types.ts';
import { AppError } from '../errors.ts';
import { assertMayLookUp, finishLookup, startBatch } from './enrichment.ts';
import type { LookupRow } from './enrichment.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, MANAGERS, requireRow } from './shared.ts';

const naicsField = z.string().regex(/^\d{2,6}$/, 'must be a NAICS code of 2 to 6 digits');

const STALE_MINUTES = 10;

/** Refuses a second lookup of the same NAICS code while one is still pending (and not abandoned as stale). */
function assertIndustryNotRunning(db: DatabaseSync, sentJson: string, now: string): void {
  const since = new Date(Date.parse(now) - STALE_MINUTES * 60_000).toISOString();
  const running = db
    .prepare(
      `SELECT 1 FROM enrichment_lookups
       WHERE provider = 'viq' AND company_id IS NULL AND outcome = 'pending'
         AND sent_json = ? AND started_at > ?`,
    )
    .get(sentJson, since);
  if (running) {
    throw new AppError(409, 'A lookup of this industry is already running');
  }
}

/**
 * Starts an industry lookup: checks that Vertical IQ is on, its pause and its cap, and logs a
 * pending row with the NAICS code, which is all that is sent. No company is named. The call is made
 * by the server outside this transaction and written by `enrichment.applyIndustry`.
 */
export const enrichmentStartIndustryLookup = defineCommand({
  schema: z.strictObject({ naics: naicsField }),
  roles: MANAGERS,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    assertMayLookUp(db, 'viq', monthOf(configuredDateOf(now)), now);
    const client = currentEnrichment()?.providers.viq.client;
    const sent = client?.industry ? (client.industrySent?.(input.naics) ?? {}) : null;
    if (!sent) {
      throw new AppError(409, 'Vertical IQ cannot look up an industry.');
    }
    assertIndustryNotRunning(db, JSON.stringify(sent), now);
    const id = randomUUID();
    db.prepare(
      `INSERT INTO enrichment_lookups
         (id, provider, company_id, started_by, started_at, sent_json, outcome, units_reserved)
       VALUES (?, 'viq', NULL, ?, ?, ?, 'pending', 1)`,
    ).run(id, actor.id, now, JSON.stringify(sent));
    return {
      recordType: 'enrichment_lookup',
      recordId: id,
      before: null,
      after: { naics: input.naics, by: actor.id },
      result: { id, version: 1, naics: input.naics },
    };
  },
});

const profileSchema = z.strictObject({
  naics: naicsField,
  outlook: z.enum(OUTLOOKS).nullable(),
  title: z.string().max(200),
  ref: z.string().max(100),
  points: z.array(z.string().min(1).max(400)).max(5),
});
type Profile = z.infer<typeof profileSchema>;

/** The source record of this version of an industry's content; an unchanged answer reuses its record. */
function storeSource(db: DatabaseSync, profile: Profile, batchId: string, now: string): string {
  const payload = JSON.stringify(profile);
  const sha = createHash('sha256').update(payload).digest('hex');
  const key = `industry:${profile.naics}`;
  const found = db
    .prepare(
      `SELECT id FROM source_records
       WHERE source_system = 'enrichment:viq' AND source_key = ? AND raw_sha256 = ?`,
    )
    .get(key, sha) as { id: string } | undefined;
  if (found) {
    return found.id;
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO source_records
       (id, batch_id, source_system, source_file, source_locator, source_key, raw_sha256, payload,
        record_type, record_id, created_at)
     VALUES (?, ?, 'enrichment:viq', 'industry lookup', '', ?, ?, ?, 'industry_profile', ?, ?)`,
  ).run(id, batchId, key, sha, payload, profile.naics, now);
  return id;
}

function writeProfile(db: DatabaseSync, profile: Profile, source: string, now: string): void {
  db.prepare(
    `INSERT INTO industry_profiles
       (naics, outlook, title, profile_ref, talking_points, fetched_at, source_record_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (naics) DO UPDATE SET
       outlook = excluded.outlook, title = excluded.title, profile_ref = excluded.profile_ref,
       talking_points = excluded.talking_points, fetched_at = excluded.fetched_at,
       source_record_id = excluded.source_record_id, version = industry_profiles.version + 1`,
  ).run(
    profile.naics,
    profile.outlook,
    profile.title,
    profile.ref,
    JSON.stringify(profile.points),
    now,
    source,
  );
}

/** The latest attempt at a NAICS code, whatever came of it; the weekly runner waits on it. */
function recordAttempt(db: DatabaseSync, naics: string, outcome: string, now: string): void {
  db.prepare(
    `INSERT INTO industry_attempts (naics, outcome, attempted_at) VALUES (?, ?, ?)
     ON CONFLICT (naics) DO UPDATE SET outcome = excluded.outcome,
       attempted_at = excluded.attempted_at`,
  ).run(naics, outcome, now);
}

/** Writes the result of an industry lookup the server made: the profile (already screened), its source and the log row. */
export const enrichmentApplyIndustry = defineCommand({
  schema: z.strictObject({
    lookupId: z.uuid(),
    naics: naicsField,
    outcome: z.enum(['ok', 'no_match', 'error', 'rate_limited']),
    message: z.string().max(500),
    code: z.string().max(60).nullable(),
    retryAfterSeconds: z.number().int().min(0).max(86_400).nullable(),
    units: z.number().int().min(0).max(1000),
    profile: profileSchema.nullable(),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const lookup = requireRow<LookupRow>(db, 'enrichment_lookups', input.lookupId, 'Lookup');
    if (lookup.outcome !== 'pending' || lookup.company_id !== null) {
      throw new AppError(409, 'That lookup has finished');
    }
    const keep = input.outcome === 'ok' ? input.profile : null;
    const batchId = keep ? startBatch(db, lookup, now) : null;
    if (keep && batchId) {
      writeProfile(db, keep, storeSource(db, keep, batchId, now), now);
    }
    finishLookup(db, lookup, input, batchId, now);
    recordAttempt(db, input.naics, input.outcome, now);
    return {
      recordType: 'enrichment_lookup',
      recordId: lookup.id,
      before: { outcome: 'pending' },
      after: { outcome: input.outcome, units: input.units, naics: input.naics },
      result: { id: lookup.id, version: 1 },
    };
  },
});

export const enrichmentIndustryCommands: CommandRegistry = {
  'enrichment.startIndustryLookup': enrichmentStartIndustryLookup,
  'enrichment.applyIndustry': enrichmentApplyIndustry,
};

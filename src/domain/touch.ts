import type { DatabaseSync } from 'node:sqlite';
import type { Sight } from '../auth/sight.ts';
import { RELATIONSHIP_TIERS, labelOf } from './vocab.ts';
import { contactCutoff, daysSinceContact, lastContactSql } from './last-contact.ts';

/**
 * Relationship coverage. A company with a tier should hear from its banker at least every
 * `cadence_days` (admin-set per tier, `relationship_tier_cadences`). It is due for a touch when its
 * last call, meeting or email that has happened and the viewer sees is older than that, or when
 * there is none. Notes never count (`lastContactSql`). A company with no tier is never due.
 */
export type TierCadence = { id: string; tier: string; cadence_days: number; version: number };

export type DueCompany = {
  id: string;
  legal_name: string;
  tier: string;
  owner_id: string | null;
  owner_name: string | null;
  cadence_days: number;
  last_contact: string | null;
};

export function tierCadences(db: DatabaseSync): TierCadence[] {
  return db
    .prepare('SELECT id, tier, cadence_days, version FROM relationship_tier_cadences ORDER BY tier')
    .all() as TierCadence[];
}

/**
 * A condition on companies aliased `alias`: the company is due for a touch on `today`. A contact
 * counts as recent when it falls on or after the start of the local day `cadence` days ago, so a
 * company is due once more days than its cadence have passed (tier A, 30: due on day 31).
 */
export function dueForTouchClause(
  db: DatabaseSync,
  alias: string,
  today: string,
  sight: Sight,
): { sql: string; params: (string | number)[] } {
  const cadences = tierCadences(db);
  if (cadences.length === 0) {
    return { sql: '0', params: [] };
  }
  const cases = cadences.map(() => 'WHEN ? THEN ?').join(' ');
  const params = cadences.flatMap((row) => [row.tier, contactCutoff(row.cadence_days + 1, today)]);
  const last = lastContactSql('company', `${alias}.id`, sight);
  return {
    sql: `(${alias}.tier IS NOT NULL AND ${alias}.archived_at IS NULL
      AND (${last} IS NULL OR ${last} < (CASE ${alias}.tier ${cases} END)))`,
    params,
  };
}

/** Who to list: one banker's companies, the companies of the people in some teams, or everyone's. */
export type TouchOwners = { ownerId: string } | { unitIds: readonly string[] } | 'all';

function ownerSql(owners: TouchOwners): { sql: string; params: string[] } {
  if (owners === 'all') {
    return { sql: 'c.owner_id IS NOT NULL', params: [] };
  }
  if ('ownerId' in owners) {
    return { sql: 'c.owner_id = ?', params: [owners.ownerId] };
  }
  const marks = owners.unitIds.map(() => '?').join(', ') || 'NULL';
  return {
    sql: `c.owner_id IN (SELECT id FROM users WHERE unit_id IN (${marks}))`,
    params: [...owners.unitIds],
  };
}

/** Companies due for a touch, longest overdue first (never contacted before all others). */
export function dueForTouch(
  db: DatabaseSync,
  sight: Sight,
  today: string,
  owners: TouchOwners,
): DueCompany[] {
  const due = dueForTouchClause(db, 'c', today, sight);
  const owner = ownerSql(owners);
  const rows = db
    .prepare(
      `SELECT c.id, c.legal_name, c.tier, c.owner_id, u.display_name AS owner_name,
              t.cadence_days, ${lastContactSql('company', 'c.id', sight)} AS last_contact
       FROM companies c JOIN relationship_tier_cadences t ON t.tier = c.tier
       LEFT JOIN users u ON u.id = c.owner_id
       WHERE ${owner.sql} AND ${due.sql}`,
    )
    .all(...owner.params, ...due.params) as DueCompany[];
  return rows.sort(
    (left, right) =>
      overdueDays(right, today) - overdueDays(left, today) ||
      left.legal_name.localeCompare(right.legal_name),
  );
}

/** Days past the cadence; a company never contacted sorts first. */
function overdueDays(row: DueCompany, today: string): number {
  const since = daysSinceContact(row.last_contact, today);
  return since === null ? Number.MAX_SAFE_INTEGER : since - row.cadence_days;
}

/** "31 days since last contact, tier A is 30", or "No call, meeting or email yet, tier A is 30". */
export function touchReason(row: DueCompany, today: string): string {
  const since = daysSinceContact(row.last_contact, today);
  const tier = `tier ${labelOf(RELATIONSHIP_TIERS, row.tier)} is ${row.cadence_days}`;
  return since === null
    ? `No call, meeting or email yet, ${tier}`
    : `${since} days since last contact, ${tier}`;
}

import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import { lastContactSql } from '../../domain/last-contact.ts';
import type { Sight } from '../../auth/sight.ts';
import { addMonths } from '../../dates.ts';

export type Metrics = {
  referred: number;
  won: number;
  wonCents: number;
  loans: number;
  loanCents: number;
};

export const NO_METRICS: Metrics = { referred: 0, won: 0, wonCents: 0, loans: 0, loanCents: 0 };

/** The first referral date counted in "the last 12 months". */
export function windowStart(today: string): string {
  return addMonths(today, -12);
}

/**
 * Per source, the deals referred on or after `from` (by referral date, else the day the deal was
 * created), how many of those were won, their closed amount, and the loans booked from them
 * (pending loans do not count).
 */
export function metricsBySource(
  db: DatabaseSync,
  sight: Sight,
  from: string,
): Map<string, Metrics> {
  const rows = db
    .prepare(
      `WITH facts AS (
         SELECT d.referral_source_id AS source_id, d.status, d.closed_amount_cents,
                (SELECT count(*) FROM loans l WHERE l.deal_id = d.id AND l.status <> 'pending'
                    AND ${visibleSql(sight, 'loans', 'l')}) AS loans,
                (SELECT coalesce(sum(l.original_amount_cents), 0) FROM loans l
                  WHERE l.deal_id = d.id AND l.status <> 'pending'
                    AND ${visibleSql(sight, 'loans', 'l')}) AS loan_cents
         FROM deals d
         WHERE d.referral_source_id IS NOT NULL
           AND coalesce(d.referred_on, substr(d.created_at, 1, 10)) >= ?
           AND ${visibleSql(sight, 'deals', 'd')}
       )
       SELECT source_id, count(*) AS referred,
              sum(status = 'won') AS won,
              coalesce(sum(CASE WHEN status = 'won' THEN closed_amount_cents END), 0) AS won_cents,
              coalesce(sum(CASE WHEN status = 'won' THEN loans END), 0) AS loans,
              coalesce(sum(CASE WHEN status = 'won' THEN loan_cents END), 0) AS loan_cents
       FROM facts GROUP BY source_id`,
    )
    .all(from) as Array<Record<string, number | string>>;
  const byId = new Map<string, Metrics>();
  for (const row of rows) {
    byId.set(String(row.source_id), {
      referred: Number(row.referred),
      won: Number(row.won),
      wonCents: Number(row.won_cents),
      loans: Number(row.loans),
      loanCents: Number(row.loan_cents),
    });
  }
  return byId;
}

export type SourceRow = {
  id: string;
  kind: string;
  name: string;
  contact_id: string | null;
  company_id: string | null;
  user_id: string | null;
  owner_id: string | null;
  owner_name: string | null;
  system_key: string | null;
  active: number;
  notes: string | null;
  version: number;
  linked_name: string | null;
};

const SOURCE_SQL = `SELECT r.*, u.display_name AS owner_name,
         coalesce(c.display_name, co.legal_name, lu.display_name) AS linked_name
       FROM referral_sources r
       LEFT JOIN users u ON u.id = r.owner_id
       LEFT JOIN contacts c ON c.id = r.contact_id
       LEFT JOIN companies co ON co.id = r.company_id
       LEFT JOIN users lu ON lu.id = r.user_id`;

export function listSources(db: DatabaseSync): SourceRow[] {
  return db.prepare(`${SOURCE_SQL} ORDER BY r.name COLLATE NOCASE, r.id`).all() as SourceRow[];
}

export function findSource(db: DatabaseSync, id: string): SourceRow | undefined {
  return db.prepare(`${SOURCE_SQL} WHERE r.id = ?`).get(id) as SourceRow | undefined;
}

/**
 * Per source, the time of the newest call, meeting or email the viewer can see, linked to the
 * source or to the contact or company it stands for; sources never contacted map to null.
 */
export function lastContactBySource(db: DatabaseSync, sight: Sight): Map<string, string | null> {
  const rows = db
    .prepare(
      `SELECT r.id, ${lastContactSql('source', 'r.id', sight)} AS last FROM referral_sources r`,
    )
    .all() as Array<{ id: string; last: string | null }>;
  return new Map(rows.map((row) => [row.id, row.last]));
}

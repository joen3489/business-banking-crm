import { sightOf } from '../auth/sight.ts';
import { REFERRAL_KINDS, labelOf } from '../domain/vocab.ts';
import { referralSourcePath } from '../http/paths.ts';
import { visibleSql } from '../auth/scope.ts';
import { dealClauses } from './filters.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type SourceTotals = {
  id: string;
  name: string;
  kind: string;
  referred: number;
  won: number;
  won_cents: number;
  loans: number;
  balance_cents: number;
};

/**
 * Per referral source: deals referred in the range (by referral date, else creation date), the
 * wins and their closed amount, and the loans booked from those wins (pending loans excluded) with
 * their current balance.
 */
function sourceTotals(context: ReportContext): SourceTotals[] {
  const { db, filters } = context;
  const sight = sightOf(db, context.actor);
  const clauses = dealClauses(db, filters, sight);
  const loansSeen = visibleSql(sight, 'loans', 'l');
  return db
    .prepare(
      `WITH facts AS (
         SELECT d.referral_source_id AS source_id, d.status, d.closed_amount_cents,
                (SELECT count(*) FROM loans l WHERE l.deal_id = d.id AND l.status <> 'pending' AND ${loansSeen}) AS loans,
                (SELECT coalesce(sum(l.current_balance_cents), 0) FROM loans l
                  WHERE l.deal_id = d.id AND l.status <> 'pending' AND ${loansSeen}) AS balance
         FROM deals d
         WHERE d.referral_source_id IS NOT NULL
           AND coalesce(d.referred_on, substr(d.created_at, 1, 10)) BETWEEN ? AND ?
           ${clauses.sql.map((sql) => `AND ${sql}`).join(' ')}
       )
       SELECT r.id, r.name, r.kind, count(*) AS referred, sum(f.status = 'won') AS won,
              coalesce(sum(CASE WHEN f.status = 'won' THEN f.closed_amount_cents END), 0) AS won_cents,
              coalesce(sum(CASE WHEN f.status = 'won' THEN f.loans END), 0) AS loans,
              coalesce(sum(CASE WHEN f.status = 'won' THEN f.balance END), 0) AS balance_cents
       FROM facts f JOIN referral_sources r ON r.id = f.source_id
       GROUP BY r.id ORDER BY referred DESC, r.name COLLATE NOCASE, r.id`,
    )
    .all(filters.from, filters.to, ...clauses.params) as SourceTotals[];
}

export function referralSections(context: ReportContext): Section[] {
  const rows = sourceTotals(context).map((source): Cell[] => [
    { text: source.name, href: referralSourcePath(source.id) },
    labelOf(REFERRAL_KINDS, source.kind),
    source.referred,
    source.won,
    { cents: source.won_cents },
    source.loans,
    { cents: source.balance_cents },
  ]);
  return [
    {
      slug: 'referrals',
      title: 'Referral sources',
      headers: [
        'Source',
        'Kind',
        'Deals referred',
        'Won',
        'Won amount',
        'Loans booked',
        'Loan balance',
      ],
      rows,
      numeric: [3, 4, 5, 6, 7],
      empty: 'No deals were referred in this range.',
    },
  ];
}

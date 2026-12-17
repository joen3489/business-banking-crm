import { sightOf } from '../auth/sight.ts';
import { COMPETITORS, LOST_REASONS, labelOf } from '../domain/vocab.ts';
import { dealClauses, reportPipelines } from './filters.ts';
import { average, median, rateBps } from './table.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type ClosedDeal = {
  pipeline_id: string;
  status: 'won' | 'lost';
  lost_reason: string | null;
  lost_competitor: string | null;
  days: number;
};

function createdCounts(context: ReportContext): Map<string, number> {
  const { db, filters } = context;
  const clauses = dealClauses(db, filters, sightOf(db, context.actor));
  const rows = db
    .prepare(
      `SELECT d.pipeline_id, count(*) AS n FROM deals d
       WHERE substr(d.created_at, 1, 10) BETWEEN ? AND ?
         ${clauses.sql.map((sql) => `AND ${sql}`).join(' ')}
       GROUP BY d.pipeline_id`,
    )
    .all(filters.from, filters.to, ...clauses.params) as Array<{ pipeline_id: string; n: number }>;
  return new Map(rows.map((row) => [row.pipeline_id, row.n]));
}

function closedDeals(context: ReportContext): ClosedDeal[] {
  const { db, filters } = context;
  const clauses = dealClauses(db, filters, sightOf(db, context.actor));
  return db
    .prepare(
      `SELECT d.pipeline_id, d.status, d.lost_reason, d.lost_competitor,
              max(0, CAST(round(julianday(d.closed_on) - julianday(substr(d.created_at, 1, 10))) AS INTEGER)) AS days
       FROM deals d
       WHERE d.status <> 'open' AND d.closed_on BETWEEN ? AND ?
         ${clauses.sql.map((sql) => `AND ${sql}`).join(' ')}`,
    )
    .all(filters.from, filters.to, ...clauses.params) as ClosedDeal[];
}

function pipelineRow(name: string, created: number, closed: ClosedDeal[]): Cell[] {
  const won = closed.filter((deal) => deal.status === 'won').length;
  const days = closed.map((deal) => deal.days);
  return [
    name,
    created,
    won,
    closed.length - won,
    { bps: rateBps(won, closed.length) },
    average(days),
    median(days),
  ];
}

function lostReasonRows(closed: ClosedDeal[]): Cell[][] {
  const lost = closed.filter((deal) => deal.status === 'lost');
  const counts = new Map<string, number>();
  for (const deal of lost) {
    const reason = labelOf(LOST_REASONS, deal.lost_reason);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([reason, count]) => [reason, count, { bps: rateBps(count, lost.length) }]);
}

/**
 * Deals lost because the member chose another lender, by the lender named (archived lenders keep
 * their label); "Not recorded" when no lender was named.
 */
function competitorRows(closed: ClosedDeal[]): Cell[][] {
  const lost = closed.filter(
    (deal) => deal.status === 'lost' && deal.lost_reason === 'chose_another_lender',
  );
  const counts = new Map<string, number>();
  for (const deal of lost) {
    const lender = deal.lost_competitor
      ? labelOf(COMPETITORS, deal.lost_competitor)
      : 'Not recorded';
    counts.set(lender, (counts.get(lender) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([lender, count]) => [lender, count, { bps: rateBps(count, lost.length) }]);
}

/**
 * Per pipeline: deals created in the range, and the deals won and lost (closed in the range) with
 * the win rate and the days from creation to close; then the members' reasons for lost deals.
 */
export function conversionSections(context: ReportContext): Section[] {
  const created = createdCounts(context);
  const closed = closedDeals(context);
  const rows = reportPipelines(context.db, context.filters.pipelineId).map((pipeline) =>
    pipelineRow(
      pipeline.name,
      created.get(pipeline.id) ?? 0,
      closed.filter((deal) => deal.pipeline_id === pipeline.id),
    ),
  );
  return [
    {
      slug: 'conversion',
      title: 'Win rate by pipeline',
      headers: [
        'Pipeline',
        'Created',
        'Won',
        'Lost',
        'Win rate',
        'Average days to close',
        'Median days to close',
      ],
      rows,
      numeric: [2, 3, 4, 5, 6, 7],
      empty: 'There are no pipelines to report on.',
    },
    {
      slug: 'lost-reasons',
      title: 'Lost reasons (the member’s outcome)',
      headers: ['Reason', 'Deals', 'Share of lost'],
      rows: lostReasonRows(closed),
      numeric: [2, 3],
      empty: 'No deals were lost in this range.',
    },
    {
      slug: 'lost-competitors',
      title: 'Lost to another lender, by lender',
      headers: ['Lender', 'Deals', 'Share of deals lost to another lender'],
      rows: competitorRows(closed),
      phone: ['r-title', 'r-end', 'r-sub'],
      numeric: [2, 3],
      empty: 'No deals were lost to another lender in this range.',
    },
  ];
}

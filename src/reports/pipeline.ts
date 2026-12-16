import { visibleSql } from '../auth/scope.ts';
import { isRelationshipPipeline } from '../domain/relationships.ts';
import { sightOf } from '../auth/sight.ts';
import { activePipelines, boardFilters, openBoardDeals } from '../http/pages/board-data.ts';
import type { BoardDeal } from '../http/pages/board-data.ts';
import { activeStages } from '../http/pages/deal-data.ts';
import { stageChart } from '../charts/stage-chart.ts';
import { matchesRenewal, renewalChoice } from './filters.ts';
import { teamClause } from './team.ts';
import { rateBps } from './table.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type Totals = { count: number; cents: number; weighted: number };

/** The board's own weighting: a deal's amount times its current probability. */
function weightedCents(deal: BoardDeal): number {
  return Math.round(((deal.amount_cents ?? 0) * deal.probability_bps) / 10_000);
}

function totalsOf(deals: BoardDeal[]): Totals {
  return {
    count: deals.length,
    cents: deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0),
    weighted: deals.reduce((sum, deal) => sum + weightedCents(deal), 0),
  };
}

function totalsRow(pipeline: string, label: string, totals: Totals, whole: number): Cell[] {
  return [
    pipeline,
    label,
    totals.count,
    { cents: totals.cents },
    { cents: totals.weighted },
    { bps: rateBps(totals.weighted, whole) },
  ];
}

/** With a team chosen, the deals (already visible) stamped in it or below it; otherwise null. */
function teamDealIds(context: ReportContext): Set<string> | null {
  const { db, actor, filters } = context;
  const team = teamClause(db, filters.teamId, 'd');
  if (!team) {
    return null;
  }
  const rows = db
    .prepare(
      `SELECT d.id FROM deals d WHERE ${team} AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}`,
    )
    .all() as Array<{ id: string }>;
  return new Set(rows.map((row) => row.id));
}

/** The visible open deals that renew a loan, for the "New money | Renewals" choice. */
function renewalDealIds(context: ReportContext): Set<string> {
  const { db, actor } = context;
  const rows = db
    .prepare(
      `SELECT d.id FROM deals d
       WHERE d.renews_loan_id IS NOT NULL AND d.status = 'open'
         AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}`,
    )
    .all() as Array<{ id: string }>;
  return new Set(rows.map((row) => row.id));
}

/**
 * Open deals by pipeline and stage, from the board's own query, so each pipeline's totals equal
 * what its board shows for the same owner, product and expected-close filters.
 */
export function pipelineSections(context: ReportContext): Section[] {
  const { db, actor, today, params, filters } = context;
  const boardParams = boardFilters(params);
  const rows: Cell[][] = [];
  const inTeam = teamDealIds(context);
  const choice = renewalChoice(params);
  const renewals = choice ? renewalDealIds(context) : new Set<string>();
  const wanted = (deal: BoardDeal) =>
    (!inTeam || inTeam.has(deal.id)) &&
    matchesRenewal(choice, renewals.has(deal.id) ? deal.id : null);
  for (const pipeline of activePipelines(db)) {
    // Product pipelines by default; a relationship pipeline only when chosen.
    const shown = filters.pipelineId
      ? pipeline.id === filters.pipelineId
      : !isRelationshipPipeline(db, pipeline.id);
    if (!shown) {
      continue;
    }
    const deals = openBoardDeals(
      db,
      pipeline.id,
      boardParams,
      actor.id,
      today,
      sightOf(db, actor),
    ).filter(wanted);
    const whole = totalsOf(deals).weighted;
    for (const stage of activeStages(db, pipeline.id).filter((item) => item.kind === 'open')) {
      const inStage = totalsOf(deals.filter((deal) => deal.stage_id === stage.id));
      rows.push(totalsRow(pipeline.name, stage.name, inStage, whole));
    }
    rows.push(totalsRow(pipeline.name, 'Total', totalsOf(deals), whole));
  }
  return [
    {
      slug: 'pipeline',
      title: 'Open deals by stage',
      chart: stageChart(rows),
      headers: ['Pipeline', 'Stage', 'Deals', 'Amount', 'Weighted amount', 'Share of weighted'],
      rows,
      numeric: [3, 4, 5, 6],
      empty: 'There are no pipelines to report on.',
    },
  ];
}

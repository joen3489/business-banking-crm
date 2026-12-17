import { PRODUCT_FAMILY_SQL } from './deal-data.ts';
import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import { lastTouchSql } from '../../domain/last-contact.ts';
import type { Sight } from '../../auth/sight.ts';
import { daysBetween } from './deal-data.ts';
import { STAGE_RULE_COLUMNS, classifyDeal } from './today-deals.ts';

/** One open deal as My pipeline shows it. */
export type PipelineDeal = {
  id: string;
  name: string;
  company_id: string;
  company_name: string;
  owner_id: string | null;
  owner_name: string | null;
  pipeline_name: string;
  pipeline_kind: string;
  stage_id: string;
  stage_name: string;
  amount_cents: number | null;
  probability_bps: number;
  expected_close_on: string | null;
  next_step: string | null;
  stage_entered_at: string;
  created_at: string;
  last_activity: string | null;
  product: string;
  product_family: string | null;
  /** Document requests on the deal still outstanding. */
  outstanding_items: number;
};

export type Totals = { count: number; amount: number; weighted: number };

export type StageGroup = {
  stageId: string;
  title: string;
  deals: PipelineDeal[];
  totals: Totals;
};

/** Open deals the viewer sees, in pipeline and stage order, then soonest expected close first. */
export function myPipelineDeals(
  db: DatabaseSync,
  sight: Sight,
  ownerId: string | null,
): PipelineDeal[] {
  const owner = ownerId ? 'AND d.owner_id = ?' : '';
  return db
    .prepare(
      `SELECT d.id, d.name, d.company_id, c.legal_name AS company_name, d.owner_id,
              u.display_name AS owner_name, p.name AS pipeline_name, CASE WHEN p.referral_out = 1 THEN 'referral' ELSE p.kind END AS pipeline_kind, d.stage_id,
              s.name AS stage_name, d.amount_cents, d.probability_bps, d.expected_close_on,
              d.next_step, d.stage_entered_at, d.created_at, d.product,
              ${PRODUCT_FAMILY_SQL} AS product_family,
              (SELECT count(*) FROM deal_requests r WHERE r.deal_id = d.id AND r.status = 'requested'
                 AND ${visibleSql(sight, 'deal_requests', 'r')}) AS outstanding_items,
              ${STAGE_RULE_COLUMNS},
              ${lastTouchSql('d.id', sight)} AS last_activity
       FROM deals d JOIN companies c ON c.id = d.company_id
       JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.status = 'open' ${owner} AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY p.position, s.position, d.expected_close_on IS NULL, d.expected_close_on,
                d.name COLLATE NOCASE, d.id`,
    )
    .all(...(ownerId ? [ownerId] : [])) as PipelineDeal[];
}

/** The board's own weighting: amount times the deal's current chance to close. */
export function weightedOf(deal: PipelineDeal): number {
  return Math.round(((deal.amount_cents ?? 0) * deal.probability_bps) / 10_000);
}

export function totalsOf(deals: PipelineDeal[]): Totals {
  return {
    count: deals.length,
    amount: deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0),
    weighted: deals.reduce((sum, deal) => sum + weightedOf(deal), 0),
  };
}

/** Deals grouped by stage in the order the query gave; a stage carries its pipeline's name when several are in use. */
export function groupByStage(deals: PipelineDeal[]): StageGroup[] {
  const several = new Set(deals.map((deal) => deal.pipeline_name)).size > 1;
  const groups = new Map<string, PipelineDeal[]>();
  deals.forEach((deal) => groups.set(deal.stage_id, [...(groups.get(deal.stage_id) ?? []), deal]));
  return [...groups.entries()].map(([stageId, inStage]) => {
    const first = inStage[0] as PipelineDeal;
    const title = several ? `${first.pipeline_name}: ${first.stage_name}` : first.stage_name;
    return { stageId, title, deals: inStage, totals: totalsOf(inStage) };
  });
}

/** Whole days in the current stage, from the date the deal entered it. */
export function daysInStageOf(deal: PipelineDeal, today: string): number {
  return daysBetween(deal.stage_entered_at, today);
}

/** The reasons the Today page would call this deal stuck; empty when it is not. */
export function stuckReasonsOf(deal: PipelineDeal, today: string): string[] {
  const { group, reasons } = classifyDeal(deal, today);
  return group === 'stuck' ? reasons : [];
}

import { PRODUCT_FAMILY_SQL, productConditions } from './deal-data.ts';
import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import { lastTouchSql } from '../../domain/last-contact.ts';
import type { Sight } from '../../auth/sight.ts';
import { ownerFilter } from './filters.ts';
import { STAGE_RULE_COLUMNS } from './today-deals.ts';
import { addMonths } from '../../dates.ts';
import { productDealSql } from '../../domain/relationships.ts';

export type BoardFilters = { owner: string; product: string; family?: string; close: string };

export type BoardDeal = {
  id: string;
  name: string;
  stage_id: string;
  version: number;
  company_id: string;
  company_name: string;
  amount_cents: number | null;
  probability_bps: number;
  owner_name: string | null;
  stage_entered_at: string;
  expected_close_on: string | null;
  next_step: string | null;
  next_step_on: string | null;
  forecast_category: string;
  created_at: string;
  last_activity: string | null;
  product: string;
  product_family: string | null;
  /**
   * On a relationship card: the company's open product deals the viewer sees, and their total. A
   * deal added from a relationship counts on that one; a deal with no stored relationship counts on
   * the company's oldest open relationship in the column (`basketSql`).
   */
  basket_count: number;
  basket_cents: number;
};

export type BoardPipeline = { id: string; key: string; name: string; kind: string };

export function boardFilters(params: URLSearchParams): BoardFilters {
  return {
    owner: params.get('owner') ?? '',
    product: params.get('product') ?? '',
    family: params.get('family') ?? '',
    close: params.get('close') ?? '',
  };
}

export function activePipelines(db: DatabaseSync): BoardPipeline[] {
  return db
    .prepare('SELECT id, key, name, kind FROM pipelines WHERE archived = 0 ORDER BY position')
    .all() as BoardPipeline[];
}

/** The first and the exclusive last day of the month or quarter holding `today`, or null. */
export function closeWindow(close: string, today: string): [string, string] | null {
  if (close !== 'month' && close !== 'quarter') {
    return null;
  }
  const month = Number(today.slice(5, 7));
  const startMonth = close === 'month' ? month : Math.floor((month - 1) / 3) * 3 + 1;
  const start = `${today.slice(0, 4)}-${String(startMonth).padStart(2, '0')}-01`;
  return [start, addMonths(start, close === 'month' ? 1 : 3)];
}

function sharedWhere(filters: BoardFilters, actorId: string, sight: Sight) {
  const sql = ['d.pipeline_id = ?', visibleSql(sight, 'deals', 'd')];
  const params: string[] = [];
  const owner = ownerFilter('d.owner_id', filters.owner, actorId);
  if (owner) {
    sql.push(owner.sql);
    params.push(...owner.params);
  }
  productConditions(filters, (clause, ...values) => {
    sql.push(clause);
    params.push(...values);
  });
  return { sql, params };
}

/**
 * The card is the oldest open relationship of its company in its column (same pipeline and stage)
 * that the viewer sees, so a product deal with no stored relationship counts once per column.
 */
function oldestInColumnSql(sight: Sight): string {
  return `NOT EXISTS (SELECT 1 FROM deals od
    WHERE od.company_id = d.company_id AND od.pipeline_id = d.pipeline_id AND od.stage_id = d.stage_id
      AND od.status = 'open' AND od.archived_at IS NULL AND od.product = '' AND od.id <> d.id
      AND (od.created_at < d.created_at OR (od.created_at = d.created_at AND od.id < d.id))
      AND ${visibleSql(sight, 'deals', 'od')})`;
}

/**
 * A figure over the open product deals of the card's company that the viewer sees: those added from
 * this relationship, and those with no stored relationship when this card is the company's oldest
 * relationship in the column.
 */
function basketSql(figure: string, sight: Sight): string {
  return `CASE WHEN d.product = '' THEN (SELECT ${figure} FROM deals pd
    WHERE pd.company_id = d.company_id AND pd.status = 'open' AND pd.archived_at IS NULL
      AND (pd.relationship_deal_id = d.id
        OR (pd.relationship_deal_id IS NULL AND ${oldestInColumnSql(sight)}))
      AND ${productDealSql('pd')} AND ${visibleSql(sight, 'deals', 'pd')}) ELSE 0 END`;
}

/** Open deals of a pipeline that match the filters and the viewer's sight, oldest expected close first. */
export function openBoardDeals(
  db: DatabaseSync,
  pipelineId: string,
  filters: BoardFilters,
  actorId: string,
  today: string,
  sight: Sight,
): BoardDeal[] {
  const { sql, params } = sharedWhere(filters, actorId, sight);
  const window = closeWindow(filters.close, today);
  if (window) {
    sql.push('d.expected_close_on >= ? AND d.expected_close_on < ?');
    params.push(...window);
  }
  return db
    .prepare(
      `SELECT d.id, d.name, d.stage_id, d.version, d.company_id, c.legal_name AS company_name,
              d.amount_cents, d.probability_bps, u.display_name AS owner_name, d.product,
              ${PRODUCT_FAMILY_SQL} AS product_family,
              d.stage_entered_at, d.expected_close_on, d.next_step, d.next_step_on, d.forecast_category, d.created_at,
              ${STAGE_RULE_COLUMNS},
              ${lastTouchSql('d.id', sight)} AS last_activity,
              ${basketSql('count(*)', sight)} AS basket_count,
              ${basketSql('COALESCE(SUM(pd.amount_cents), 0)', sight)} AS basket_cents
       FROM deals d JOIN companies c ON c.id = d.company_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.status = 'open' AND ${sql.join(' AND ')}
       ORDER BY d.expected_close_on IS NULL, d.expected_close_on, d.name COLLATE NOCASE, d.id`,
    )
    .all(pipelineId, ...params) as BoardDeal[];
}

export type ClosedSummary = { count: number; cents: number };

/** Count and amount of deals closed with `status` on or after `since`. */
export function closedSummary(
  db: DatabaseSync,
  pipelineId: string,
  status: 'won' | 'lost',
  since: string,
  filters: BoardFilters,
  actorId: string,
  sight: Sight,
): ClosedSummary {
  const { sql, params } = sharedWhere(filters, actorId, sight);
  const row = db
    .prepare(
      `SELECT count(*) AS count,
              COALESCE(sum(COALESCE(d.closed_amount_cents, d.amount_cents)), 0) AS cents
       FROM deals d WHERE d.status = ? AND d.closed_on >= ? AND ${sql.join(' AND ')}`,
    )
    .get(status, since, pipelineId, ...params) as ClosedSummary;
  return row;
}

export type MovedDeal = {
  id: string;
  name: string;
  status: string;
  stage_id: string;
  stage_name: string;
};

/** A deal the viewer can see, with its current stage's name, for the line a move leaves behind. */
export function movedDeal(db: DatabaseSync, sight: Sight, id: string): MovedDeal | undefined {
  return db
    .prepare(
      `SELECT d.id, d.name, d.status, d.stage_id, s.name AS stage_name
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.id = ? AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(id) as MovedDeal | undefined;
}

/** The name of a stage, or an empty string when there is no such stage. */
export function stageName(db: DatabaseSync, id: string): string {
  const row = db.prepare('SELECT name FROM pipeline_stages WHERE id = ?').get(id) as
    { name: string } | undefined;
  return row?.name ?? '';
}

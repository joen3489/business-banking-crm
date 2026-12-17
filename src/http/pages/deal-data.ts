import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import { lastTouchSql } from '../../domain/last-contact.ts';
import {
  productDealSql,
  referralOutDealSql,
  relationshipDealSql,
} from '../../domain/relationships.ts';
import { configuredDateOf } from '../../dates.ts';
import type { Sight } from '../../auth/sight.ts';
import { ownerFilter } from './filters.ts';
import { formatWholeDollars } from '../../money.ts';
import { closeWindow } from './board-data.ts';
import { STAGE_RULE_COLUMNS, attentionReasons } from './today-deals.ts';

/** Deals a contact is on: as the primary contact or as one of the deal's people. Takes the contact id twice. */
export const CONTACT_DEALS_SQL = `SELECT id FROM deals WHERE primary_contact_id = ?
  UNION SELECT deal_id FROM deal_contacts WHERE contact_id = ?`;

/** Contacts on a deal: its primary contact and its people. Takes the deal id twice. */
export const DEAL_CONTACTS_SQL = `SELECT primary_contact_id AS id FROM deals WHERE id = ? AND primary_contact_id IS NOT NULL
  UNION SELECT contact_id FROM deal_contacts WHERE deal_id = ?`;
import type { DealTerms } from './deal-terms.ts';
import type { Option } from './widgets.ts';

export type DealListRow = Pick<
  DealTerms,
  | 'rate_bps'
  | 'term_months'
  | 'amortization_months'
  | 'purpose'
  | 'collateral'
  | 'property_address'
  | 'next_step'
  | 'next_step_on'
> & {
  id: string;
  name: string;
  company_id: string;
  company_name: string;
  pipeline_id: string;
  pipeline_name: string;
  stage_name: string;
  product: string;
  product_family: string | null;
  referral_source_name: string | null;
  status: 'open' | 'won' | 'lost';
  amount_cents: number | null;
  owner_id: string | null;
  owner_name: string | null;
  expected_close_on: string | null;
  probability_bps: number;
  stage_entered_at: string;
  created_at: string;
  last_activity: string | null;
  next_task_id: string | null;
  next_task_title: string | null;
  next_task_due: string | null;
};

export type DealFilters = {
  pipelineId: string;
  /** A product key, and a product family key; empty for any. */
  product?: string;
  family?: string;
  stageId: string;
  owner: string;
  status: string;
  text: string;
  /** Open deals at least this many days in their stage; 0 for no limit. */
  stageDays: number;
  /** Open deals with no activity for at least this many days; 0 for no limit. */
  quietDays: number;
  /** Only open deals that the Today page would flag. */
  attention: boolean;
  /** `month` or `quarter`: only deals whose expected close falls in the current one; empty for any. */
  close: string;
  /** Empty: product deals; `relationship`: relationship deals; `all`: both. A chosen pipeline wins. */
  kind?: string;
};

/**
 * Whole days from `from` to `to`, never below zero. A timestamp counts on its local calendar date
 * (CRM_TIME_ZONE), like `today`; a UTC date would put an evening change on tomorrow and show -1.
 */
export function daysBetween(from: string, to: string): number {
  const start = Date.parse(configuredDateOf(from));
  const end = Date.parse(configuredDateOf(to));
  return Math.max(0, Math.round((end - start) / 86_400_000));
}

/** The amount a deal is expected to bring, weighted by its stage probability. */
export function weightedCents(deal: DealListRow): number | null {
  return deal.amount_cents === null
    ? null
    : Math.round((deal.amount_cents * deal.probability_bps) / 10_000);
}

/** Days the deal has sat in its stage as of `today`. */
export function daysInStage(deal: DealListRow, today: string): number {
  return daysBetween(deal.stage_entered_at, today);
}

function closesWithin(deal: DealListRow, [first, last]: [string, string]): boolean {
  const closing = deal.expected_close_on;
  return closing !== null && closing >= first && closing < last;
}

function keepsPace(deal: DealListRow, filters: DealFilters, today: string): boolean {
  const open = deal.status === 'open';
  const quiet = daysBetween(deal.last_activity ?? deal.created_at, today);
  return (
    (!filters.attention || (open && attentionReasons(deal, today).length > 0)) &&
    (!filters.stageDays || (open && daysInStage(deal, today) >= filters.stageDays)) &&
    (!filters.quietDays || (open && quiet >= filters.quietDays))
  );
}

/** Applies the filters that need a deal's activity, time in stage and expected close window. */
export function filterByPace(deals: DealListRow[], filters: DealFilters, today: string) {
  const window = closeWindow(filters.close, today);
  return deals.filter(
    (deal) => (!window || closesWithin(deal, window)) && keepsPace(deal, filters, today),
  );
}

/** The amount a deal counts for: its closed amount once won, else the expected amount. */
/** A deal's product family key, read from the catalog. */
export const PRODUCT_FAMILY_SQL = '(SELECT pr.family FROM products pr WHERE pr.key = d.product)';

const SHOWN_AMOUNT = `CASE WHEN d.status = 'won'
  THEN COALESCE(d.closed_amount_cents, d.amount_cents) ELSE d.amount_cents END`;

/** Product and family filters; a family matches the deals whose product is in it. */
export function productConditions(
  filters: { product?: string; family?: string },
  add: (clause: string, ...values: string[]) => void,
  column = 'd.product',
): void {
  if (filters.product) {
    add(`${column} = ?`, filters.product);
  }
  if (filters.family) {
    add(`${column} IN (SELECT key FROM products WHERE family = ?)`, filters.family);
  }
}

/** With no pipeline chosen, a list shows product deals unless it asks for relationships or both. */
function kindCondition(filters: DealFilters, add: (clause: string) => void): void {
  if (filters.pipelineId || filters.kind === 'all') {
    return;
  }
  const kinds: Record<string, string> = {
    relationship: relationshipDealSql('d'),
    referral: referralOutDealSql('d'),
  };
  add(kinds[filters.kind ?? ''] ?? productDealSql('d'));
}

function conditions(
  filters: DealFilters,
  actorId: string,
  sight: Sight,
): { where: string[]; params: string[] } {
  const where: string[] = [visibleSql(sight, 'deals', 'd')];
  const params: string[] = [];
  const add = (clause: string, ...values: string[]) => {
    where.push(clause);
    params.push(...values);
  };
  if (filters.pipelineId) {
    add('d.pipeline_id = ?', filters.pipelineId);
  }
  if (filters.stageId) {
    add('d.stage_id = ?', filters.stageId);
  }
  productConditions(filters, add);
  kindCondition(filters, add);
  const owner = ownerFilter('d.owner_id', filters.owner, actorId);
  if (owner) {
    add(owner.sql, ...owner.params);
  }
  if (['open', 'won', 'lost'].includes(filters.status)) {
    add('d.status = ?', filters.status);
  }
  if (filters.text) {
    const like = `%${filters.text.replaceAll(/[\\%_]/g, (char) => `\\${char}`)}%`;
    add("(d.name LIKE ? ESCAPE '\\' OR c.legal_name LIKE ? ESCAPE '\\')", like, like);
  }
  return { where, params };
}

/** The deals the viewer's sight allows, matching the filters. */
export function listDeals(
  db: DatabaseSync,
  filters: DealFilters,
  actorId: string,
  sight: Sight,
): DealListRow[] {
  const { where, params } = conditions(filters, actorId, sight);
  const clause = `WHERE ${where.join(' AND ')}`;
  return db
    .prepare(
      `SELECT d.id, d.name, d.company_id, c.legal_name AS company_name, d.pipeline_id,
              p.name AS pipeline_name, rs.name AS referral_source_name,
              s.name AS stage_name, d.product, ${PRODUCT_FAMILY_SQL} AS product_family,
              d.status, ${SHOWN_AMOUNT} AS amount_cents, d.owner_id,
              u.display_name AS owner_name, d.expected_close_on, d.rate_bps, d.term_months,
              d.amortization_months, d.purpose, d.collateral, d.property_address, d.next_step,
              d.next_step_on, d.probability_bps,
              d.unit_id, d.closed_on, d.forecast_category, CASE WHEN p.referral_out = 1 THEN 'referral' ELSE p.kind END AS pipeline_kind,
              d.stage_entered_at, d.created_at,
              ${STAGE_RULE_COLUMNS},
              ${lastTouchSql('d.id', sight)} AS last_activity,
              (SELECT t.id FROM tasks t WHERE t.deal_id = d.id AND t.status = 'open'
                  AND ${visibleSql(sight, 'tasks', 't')}
                ORDER BY t.due_on IS NULL, t.due_on, t.id LIMIT 1) AS next_task_id,
              (SELECT t.title FROM tasks t WHERE t.deal_id = d.id AND t.status = 'open'
                  AND ${visibleSql(sight, 'tasks', 't')}
                ORDER BY t.due_on IS NULL, t.due_on, t.id LIMIT 1) AS next_task_title,
              (SELECT t.due_on FROM tasks t WHERE t.deal_id = d.id AND t.status = 'open'
                  AND ${visibleSql(sight, 'tasks', 't')}
                ORDER BY t.due_on IS NULL, t.due_on, t.id LIMIT 1) AS next_task_due
       FROM deals d
       JOIN companies c ON c.id = d.company_id
       JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       LEFT JOIN referral_sources rs ON rs.id = d.referral_source_id
       ${clause}
       ORDER BY d.expected_close_on IS NULL, d.expected_close_on, d.name COLLATE NOCASE, d.id`,
    )
    .all(...params) as DealListRow[];
}

export type DealDetail = DealTerms & {
  id: string;
  version: number;
  name: string;
  company_id: string;
  company_name: string;
  pipeline_id: string;
  pipeline_name: string;
  stage_id: string;
  stage_name: string;
  status: 'open' | 'won' | 'lost';
  product: string;
  requested_amount_cents: number | null;
  amount_cents: number | null;
  closed_amount_cents: number | null;
  probability_bps: number;
  expected_close_on: string | null;
  closed_on: string | null;
  lost_reason: string | null;
  lost_detail: string | null;
  lost_competitor: string | null;
  owner_id: string | null;
  owner_name: string | null;
  primary_contact_id: string | null;
  primary_contact_name: string | null;
  referral_source_id: string | null;
  referral_source_name: string | null;
  referred_on: string | null;
  concept_room_url: string | null;
  concept_memo_url: string | null;
  unit_id: string;
  unit_name: string;
  forecast_category: string;
  pipeline_kind: string;
  relationship_deal_id: string | null;
  relationship_size_cents: number | null;
};

/** One deal for its page, or undefined when it is missing or in a team the viewer cannot see. */
export function loadDealDetail(db: DatabaseSync, sight: Sight, id: string): DealDetail | undefined {
  return db
    .prepare(
      `SELECT d.*, c.legal_name AS company_name, p.name AS pipeline_name, CASE WHEN p.referral_out = 1 THEN 'referral' ELSE p.kind END AS pipeline_kind,
              s.name AS stage_name, u.display_name AS owner_name, k.display_name AS primary_contact_name,
              r.name AS referral_source_name, t.name AS unit_name
       FROM deals d
       JOIN units t ON t.id = d.unit_id
       JOIN companies c ON c.id = d.company_id
       JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       LEFT JOIN contacts k ON k.id = d.primary_contact_id
       LEFT JOIN referral_sources r ON r.id = d.referral_source_id
       WHERE d.id = ? AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(id) as DealDetail | undefined;
}

export type HistoryRow = {
  id: number;
  deal_id: string;
  deal_name: string;
  kind: string;
  status: string;
  amount_cents: number | null;
  from_stage: string | null;
  to_stage: string | null;
  owner_name: string | null;
  actor_name: string;
  human: number;
  at: string;
};

/** The key a history event sorts by within one timestamp; it compares like an activity id. */
export function eventKey(id: number): string {
  return `e${String(id).padStart(12, '0')}`;
}

/** Events of one deal (`deal`) or of every deal a contact is on (`contact`), newest first. */
export function dealEvents(
  db: DatabaseSync,
  scope: { deal: string } | { contact: string },
  page: { before?: [string, string] | null; limit: number },
  sight: Sight,
): HistoryRow[] {
  const params: (string | number)[] = [];
  let where = `${visibleSql(sight, 'deal_events', 'e')} AND ${visibleSql(sight, 'deals', 'd')} AND e.deal_id = ?`;
  if ('deal' in scope) {
    params.push(scope.deal);
  } else {
    where = `${visibleSql(sight, 'deal_events', 'e')} AND ${visibleSql(sight, 'deals', 'd')}
      AND e.deal_id IN (${CONTACT_DEALS_SQL})`;
    params.push(scope.contact, scope.contact);
  }
  if (page.before) {
    where += " AND (e.at < ? OR (e.at = ? AND 'e' || printf('%012d', e.id) < ?))";
    params.push(page.before[0], page.before[0], page.before[1]);
  }
  return db
    .prepare(
      `SELECT e.id, e.deal_id, d.name AS deal_name, e.kind, e.status, e.amount_cents,
              f.name AS from_stage, t.name AS to_stage,
              o.display_name AS owner_name, COALESCE(a.display_name, e.actor_id) AS actor_name,
              e.human, e.at
       FROM deal_events e
       JOIN deals d ON d.id = e.deal_id
       LEFT JOIN pipeline_stages f ON f.id = e.from_stage_id
       LEFT JOIN pipeline_stages t ON t.id = e.to_stage_id
       LEFT JOIN users o ON o.id = e.owner_id
       LEFT JOIN users a ON a.id = e.actor_id
       WHERE ${where} ORDER BY e.at DESC, e.id DESC LIMIT ${page.limit}`,
    )
    .all(...params) as HistoryRow[];
}

function describeStage(event: HistoryRow, to: string): string {
  if (event.status === 'won') {
    const amount =
      event.amount_cents === null ? '' : ` for ${formatWholeDollars(event.amount_cents)}`;
    return `Won in ${to}${amount}`;
  }
  return event.status === 'lost'
    ? `Marked lost (${to})`
    : `Moved from ${event.from_stage ?? 'a stage'} to ${to}`;
}

/** One history event in words. */
export function describeEvent(event: HistoryRow): string {
  const to = event.to_stage ?? 'a stage';
  const amount = event.amount_cents === null ? 'none' : formatWholeDollars(event.amount_cents);
  const words: Record<string, string> = {
    created: `Created in ${to}`,
    owner: event.owner_name ? `Owner set to ${event.owner_name}` : 'Owner cleared: Unassigned',
    amount: `Amount changed to ${amount}`,
    reopened: `Reopened at ${to}`,
  };
  return event.kind === 'stage' ? describeStage(event, to) : (words[event.kind] ?? event.kind);
}

export type StageInfo = {
  id: string;
  name: string;
  kind: string;
  position: number;
  /** The stage's chance to close, which a deal takes when it enters the stage. */
  chance_bps: number;
};

/** A pipeline's unarchived stages, in order. */
export function activeStages(db: DatabaseSync, pipelineId: string): StageInfo[] {
  return db
    .prepare(
      `SELECT id, name, kind, position, default_probability_bps AS chance_bps FROM pipeline_stages
       WHERE pipeline_id = ? AND archived = 0 ORDER BY position, id`,
    )
    .all(pipelineId) as StageInfo[];
}

/** Unarchived pipelines; with `kind`, only product or only relationship pipelines. */
export function pipelineOptions(db: DatabaseSync, kind?: 'product' | 'relationship'): Option[] {
  const rows = db
    .prepare(
      `SELECT id, name FROM pipelines WHERE archived = 0 AND (? IS NULL OR kind = ?)
       ORDER BY position`,
    )
    .all(kind ?? null, kind ?? null) as { id: string; name: string }[];
  return rows.map((row) => [row.id, row.name] as const);
}

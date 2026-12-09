import type { DatabaseSync } from 'node:sqlite';
import type { Option } from './widgets.ts';

export type DealListRow = {
  id: string;
  name: string;
  company_id: string;
  company_name: string;
  pipeline_name: string;
  stage_name: string;
  status: 'open' | 'won' | 'lost';
  amount_cents: number | null;
  owner_id: string | null;
  owner_name: string | null;
  expected_close_on: string | null;
};

export type DealFilters = {
  pipelineId: string;
  stageId: string;
  owner: string;
  status: string;
  text: string;
};

/** The amount a deal counts for: its closed amount once won, else the expected amount. */
const SHOWN_AMOUNT = `CASE WHEN d.status = 'won'
  THEN COALESCE(d.closed_amount_cents, d.amount_cents) ELSE d.amount_cents END`;

function conditions(filters: DealFilters, actorId: string): { where: string[]; params: string[] } {
  const where: string[] = [];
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
  if (filters.owner === 'unassigned') {
    add('d.owner_id IS NULL');
  } else if (filters.owner) {
    add('d.owner_id = ?', filters.owner === 'mine' ? actorId : filters.owner);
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

export function listDeals(db: DatabaseSync, filters: DealFilters, actorId: string): DealListRow[] {
  const { where, params } = conditions(filters, actorId);
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT d.id, d.name, d.company_id, c.legal_name AS company_name, p.name AS pipeline_name,
              s.name AS stage_name, d.status, ${SHOWN_AMOUNT} AS amount_cents, d.owner_id,
              u.display_name AS owner_name, d.expected_close_on
       FROM deals d
       JOIN companies c ON c.id = d.company_id
       JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       ${clause}
       ORDER BY d.expected_close_on IS NULL, d.expected_close_on, d.name COLLATE NOCASE, d.id`,
    )
    .all(...params) as DealListRow[];
}

export type DealDetail = {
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
  owner_id: string | null;
  owner_name: string | null;
  primary_contact_id: string | null;
  primary_contact_name: string | null;
  referral_source_id: string | null;
  referral_source_name: string | null;
  referred_on: string | null;
  concept_room_url: string | null;
  concept_memo_url: string | null;
};

export function loadDealDetail(db: DatabaseSync, id: string): DealDetail | undefined {
  return db
    .prepare(
      `SELECT d.*, c.legal_name AS company_name, p.name AS pipeline_name, s.name AS stage_name,
              u.display_name AS owner_name, k.display_name AS primary_contact_name,
              r.name AS referral_source_name
       FROM deals d
       JOIN companies c ON c.id = d.company_id
       JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       LEFT JOIN contacts k ON k.id = d.primary_contact_id
       LEFT JOIN referral_sources r ON r.id = d.referral_source_id
       WHERE d.id = ?`,
    )
    .get(id) as DealDetail | undefined;
}

export type HistoryRow = {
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

export function dealHistory(db: DatabaseSync, dealId: string): HistoryRow[] {
  return db
    .prepare(
      `SELECT e.kind, e.status, e.amount_cents, f.name AS from_stage, t.name AS to_stage,
              o.display_name AS owner_name, COALESCE(a.display_name, e.actor_id) AS actor_name,
              e.human, e.at
       FROM deal_events e
       LEFT JOIN pipeline_stages f ON f.id = e.from_stage_id
       LEFT JOIN pipeline_stages t ON t.id = e.to_stage_id
       LEFT JOIN users o ON o.id = e.owner_id
       LEFT JOIN users a ON a.id = e.actor_id
       WHERE e.deal_id = ? ORDER BY e.id`,
    )
    .all(dealId) as HistoryRow[];
}

export type StageInfo = { id: string; name: string; kind: string; position: number };

/** A pipeline's unarchived stages, in order. */
export function activeStages(db: DatabaseSync, pipelineId: string): StageInfo[] {
  return db
    .prepare(
      `SELECT id, name, kind, position FROM pipeline_stages
       WHERE pipeline_id = ? AND archived = 0 ORDER BY position, id`,
    )
    .all(pipelineId) as StageInfo[];
}

export function pipelineOptions(db: DatabaseSync): Option[] {
  const rows = db
    .prepare('SELECT id, name FROM pipelines WHERE archived = 0 ORDER BY position')
    .all() as { id: string; name: string }[];
  return rows.map((row) => [row.id, row.name] as const);
}

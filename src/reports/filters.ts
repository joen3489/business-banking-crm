import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { productDealSql } from '../domain/relationships.ts';
import type { Sight } from '../auth/sight.ts';
import { addMonths } from '../dates.ts';
import { addDays } from '../domain/key-dates.ts';
import { closeWindow } from '../http/pages/board-data.ts';
import { teamClause } from './team.ts';

export type ReportFilters = {
  from: string;
  to: string;
  pipelineId: string;
  /** `mine`, `unassigned` or a user id, as the board writes it. */
  owner: string;
  /** The user the owner filter names; empty for everyone and for unassigned. */
  ownerId: string;
  branchId: string;
  /** A unit id: only work stamped in that unit or below it. */
  teamId: string;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string | null): string {
  return value !== null && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value)) ? value : '';
}

/** First and last day (inclusive) of the quarter holding `today`. */
export function thisQuarter(today: string): [string, string] {
  const [start, after] = closeWindow('quarter', today) ?? [today, today];
  return [start, addDays(after, -1)];
}

function ownerUserId(owner: string, actorId: string): string {
  if (owner === 'mine') {
    return actorId;
  }
  return owner === 'unassigned' ? '' : owner;
}

/** The last `months` months, ending today. */
export function lastMonths(today: string, months: number): [string, string] {
  return [addDays(addMonths(today, -months), 1), today];
}

/** Reads the shared filters; a missing or bad date range falls back to `fallback`, by default this quarter. */
export function reportFilters(
  params: URLSearchParams,
  today: string,
  actorId: string,
  fallback: [string, string] = thisQuarter(today),
): ReportFilters {
  const [quarterStart, quarterEnd] = fallback;
  let from = validDate(params.get('from')) || quarterStart;
  let to = validDate(params.get('to')) || quarterEnd;
  if (from > to) {
    [from, to] = [quarterStart, quarterEnd];
  }
  const owner = params.get('owner') ?? '';
  return {
    from,
    to,
    pipelineId: params.get('pipeline') ?? '',
    owner,
    ownerId: ownerUserId(owner, actorId),
    branchId: params.get('branch') ?? '',
    teamId: params.get('team') ?? '',
  };
}

export type Clauses = { sql: string[]; params: string[] };

/** Sight, team, pipeline, owner and branch conditions on deals aliased `d`. */
export function dealClauses(db: DatabaseSync, filters: ReportFilters, sight: Sight): Clauses {
  const clauses: Clauses = { sql: [visibleSql(sight, 'deals', 'd')], params: [] };
  const team = teamClause(db, filters.teamId, 'd');
  if (team) {
    clauses.sql.push(team);
  }
  if (filters.pipelineId) {
    clauses.sql.push('d.pipeline_id = ?');
    clauses.params.push(filters.pipelineId);
  } else {
    // With no pipeline chosen, reports read product deals, so a relationship never counts twice.
    clauses.sql.push(productDealSql('d'));
  }
  if (filters.owner === 'unassigned') {
    clauses.sql.push('d.owner_id IS NULL');
  } else if (filters.ownerId) {
    clauses.sql.push('d.owner_id = ?');
    clauses.params.push(filters.ownerId);
  }
  if (filters.branchId) {
    clauses.sql.push(
      'EXISTS (SELECT 1 FROM companies bc WHERE bc.id = d.company_id AND bc.branch_id = ?)',
    );
    clauses.params.push(filters.branchId);
  }
  return clauses;
}

export type PipelineStage = { id: string; name: string; pipelineName: string };

/** Unarchived pipelines (only the one chosen, when a pipeline filter is set), in board order. */
export function reportPipelines(
  db: DatabaseSync,
  pipelineId: string,
): Array<{ id: string; name: string }> {
  const rows = db
    .prepare('SELECT id, name FROM pipelines WHERE archived = 0 ORDER BY position')
    .all() as Array<{ id: string; name: string }>;
  return pipelineId ? rows.filter((row) => row.id === pipelineId) : rows;
}

/** Open stages of the unarchived pipelines, in board order. */
export function openStages(db: DatabaseSync, pipelineId: string): PipelineStage[] {
  const rows = db
    .prepare(
      `SELECT s.id, s.name, s.pipeline_id, p.name AS pipeline_name
       FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
       WHERE s.kind = 'open' AND s.archived = 0 AND p.archived = 0
       ORDER BY p.position, s.position`,
    )
    .all() as Array<{ id: string; name: string; pipeline_id: string; pipeline_name: string }>;
  return rows
    .filter((row) => !pipelineId || row.pipeline_id === pipelineId)
    .map((row) => ({ id: row.id, name: row.name, pipelineName: row.pipeline_name }));
}

/** The "New money | Renewals | All" choice: `new`, `renewal`, or '' for all deals. */
export type RenewalChoice = 'new' | 'renewal' | '';

export function renewalChoice(params: URLSearchParams): RenewalChoice {
  const chosen = params.get('renewal') ?? '';
  return chosen === 'new' || chosen === 'renewal' ? chosen : '';
}

/** Whether a deal that does (or does not) renew a loan belongs to the choice. */
export function matchesRenewal(choice: RenewalChoice, renewsLoanId: string | null): boolean {
  return choice === '' || (choice === 'renewal') === (renewsLoanId !== null);
}

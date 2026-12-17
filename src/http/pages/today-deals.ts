import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { MANAGERS } from '../../commands/shared.ts';
import { addDays } from '../../domain/key-dates.ts';
import { productDealSql } from '../../domain/relationships.ts';
import { formatWholeDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { daysUntil } from './record-layout.ts';
import { moneyCell, table } from './widgets.ts';
import { configuredDateOf } from '../../dates.ts';

const CLOSE_SOON_DAYS = 14;
/** Without a stage's own threshold: days without activity, and days in one stage, before stuck. */
export const DEFAULT_QUIET_DAYS = 21;
export const DEFAULT_STAGE_DAYS = 30;

/** The columns every stuck check reads from the deal's stage; `d` is the deal. */
export const STAGE_RULE_COLUMNS = `(SELECT st.stuck_after_days FROM pipeline_stages st
    WHERE st.id = d.stage_id) AS stuck_after_days,
  (SELECT st.name FROM pipeline_stages st WHERE st.id = d.stage_id) AS stuck_stage_name`;

export type DealTotals = { count: number; amount: number; weighted: number };

const TOTALS = `count(*) AS count, COALESCE(SUM(amount_cents), 0) AS amount,
  COALESCE(CAST(ROUND(SUM(COALESCE(amount_cents, 0) * probability_bps / 10000.0)) AS INTEGER), 0)
    AS weighted`;

/** Open product deals (one user's, or with no owner given every deal the viewer sees): count, amount and weighted amount. */
export function openDealTotals(db: DatabaseSync, sight: Sight, ownerId?: string): DealTotals {
  const owner = ownerId ? 'AND d.owner_id = ?' : '';
  return db
    .prepare(
      `SELECT ${TOTALS} FROM deals d
       WHERE d.status = 'open' ${owner} AND ${productDealSql('d')}
         AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(...(ownerId ? [ownerId] : [])) as DealTotals;
}

/** A user's (or, with no owner, every visible) deals won in the month of `today`, with the amount they closed for. */
export function wonThisMonth(
  db: DatabaseSync,
  sight: Sight,
  ownerId: string | null,
  today: string,
) {
  const owner = ownerId ? 'AND d.owner_id = ?' : '';
  const monthStart = `${today.slice(0, 7)}-01`;
  const nextMonthStart = `${addDays(monthStart, 31).slice(0, 7)}-01`;
  return db
    .prepare(
      `SELECT count(*) AS count, COALESCE(SUM(COALESCE(closed_amount_cents, amount_cents)), 0) AS amount
       FROM deals d
       WHERE d.status = 'won' ${owner} AND d.closed_on >= ? AND d.closed_on < ?
         AND ${productDealSql('d')} AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(...(ownerId ? [ownerId] : []), monthStart, nextMonthStart) as {
    count: number;
    amount: number;
  };
}

export type AttentionDeal = {
  id: string;
  name: string;
  company_id: string;
  company_name: string;
  expected_close_on: string | null;
  next_step: string | null;
  stage_entered_at: string;
  created_at: string;
  last_activity: string | null;
  owner_id?: string | null;
  owner_name?: string | null;
  /** From the deal's stage (`STAGE_RULE_COLUMNS`): its own stuck threshold and its name. */
  stuck_after_days?: number | null;
  stuck_stage_name?: string | null;
};

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

function closeDays(deal: AttentionDeal, today: string): number | null {
  const close = deal.expected_close_on;
  return close && close <= addDays(today, CLOSE_SOON_DAYS) ? daysUntil(today, close) : null;
}

function closeText(days: number): string {
  return days < 0
    ? `Expected close ${plural(-days, 'day')} ago`
    : `Expected close in ${plural(days, 'day')}`;
}

type Limits = { quiet: number; stage: number };

/** The stage's own threshold for both clocks, else 21 days without activity and 30 in the stage. */
function limitsOf(deal: AttentionDeal): Limits {
  const own = deal.stuck_after_days ?? null;
  return { quiet: own ?? DEFAULT_QUIET_DAYS, stage: own ?? DEFAULT_STAGE_DAYS };
}

/** A deal younger than its stage's threshold is never stuck: it is still being worked up. */
function inGrace(deal: AttentionDeal, today: string): boolean {
  return daysUntil(configuredDateOf(deal.created_at), today) < limitsOf(deal).quiet;
}

/** " (Underwriting allows 14)": the threshold the deal went past, named by its stage. */
function allowance(deal: AttentionDeal, days: number): string {
  return deal.stuck_stage_name ? ` (${deal.stuck_stage_name} allows ${days})` : '';
}

/**
 * What makes a deal stuck besides a passed close date: quiet, long in one stage, no next step.
 * Quiet days count from the last activity or the stage move, whichever is later: moving a deal is
 * work on it. A deal still in its grace period has none.
 */
function stuckReasons(deal: AttentionDeal, today: string): string[] {
  if (inGrace(deal, today)) {
    return [];
  }
  const limits = limitsOf(deal);
  const reasons: string[] = [];
  const touched = [deal.last_activity, deal.stage_entered_at].filter(Boolean) as string[];
  const quiet = daysUntil(configuredDateOf(touched.sort().at(-1) ?? deal.created_at), today);
  if (quiet >= limits.quiet) {
    const what = deal.last_activity ? `No activity in ${plural(quiet, 'day')}` : 'No activity yet';
    reasons.push(`${what}${allowance(deal, limits.quiet)}`);
  }
  const inStage = daysUntil(configuredDateOf(deal.stage_entered_at), today);
  if (inStage > limits.stage) {
    reasons.push(`In stage ${plural(inStage, 'day')}${allowance(deal, limits.stage)}`);
  }
  if (!deal.next_step?.trim()) {
    reasons.push('No next step');
  }
  return reasons;
}

/** Why a deal needs attention, from its close date, last activity, time in stage and next step. */
export function attentionReasons(deal: AttentionDeal, today: string): string[] {
  const days = closeDays(deal, today);
  return [...(days === null ? [] : [closeText(days)]), ...stuckReasons(deal, today)];
}

export type DealGroup = 'stuck' | 'closing' | null;

/**
 * Which group a deal belongs to, with the reasons to show. Stuck: no activity, too long in a
 * stage, no next step, or the close date has passed, once past its grace period. Closing soon:
 * due within 14 days (or overdue in its grace period) and not stuck. A deal is never in both.
 */
export function classifyDeal(
  deal: AttentionDeal,
  today: string,
): { group: DealGroup; reasons: string[] } {
  const days = closeDays(deal, today);
  const overdue = days !== null && days < 0 && !inGrace(deal, today);
  if (stuckReasons(deal, today).length > 0 || overdue) {
    return { group: 'stuck', reasons: attentionReasons(deal, today) };
  }
  return days === null
    ? { group: null, reasons: [] }
    : { group: 'closing', reasons: [closeText(days)] };
}

/** The hover tip of a Stuck flag: "Stuck: No activity in 21 days (Underwriting allows 14)". */
export function stuckTip(reasons: readonly string[]): string {
  return `Stuck: ${reasons.join('; ')}`;
}

type OwnerTotals = DealTotals & { owner_id: string | null; owner_name: string | null };

/** "Prepare for 1:1", the banker's pipeline page; nothing for unassigned deals. */
function prepareLink(ownerId: string | null): SafeHtml | '' {
  return ownerId
    ? html` <a class="small" href="/pipeline?owner=${encodeURIComponent(ownerId)}"
        >Prepare for 1:1</a
      >`
    : '';
}

/** Managers: open deals by owner, with Unassigned linking to its filtered deal list. */
export function teamPipelineSection(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  if (!(MANAGERS as readonly string[]).includes(actor.role)) {
    return '';
  }
  const owners = db
    .prepare(
      `SELECT d.owner_id, u.display_name AS owner_name, ${TOTALS}
       FROM deals d LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.status = 'open' AND ${productDealSql('d')}
         AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}
       GROUP BY d.owner_id ORDER BY d.owner_id IS NULL, u.display_name COLLATE NOCASE`,
    )
    .all() as OwnerTotals[];
  const rows = owners.map((owner) => {
    const href = owner.owner_id
      ? `/deals?owner=${encodeURIComponent(owner.owner_id)}`
      : '/deals?owner=unassigned';
    return html`<tr>
      <td>
        <a href="${href}">${owner.owner_name ?? 'Unassigned'}</a>${prepareLink(owner.owner_id)}
      </td>
      <td>${owner.count}</td>
      <td>${moneyCell(owner.amount)}</td>
      <td>${formatWholeDollars(owner.weighted)}</td>
    </tr>`;
  });
  const headers = ['Owner', 'Open deals', 'Amount', 'Weighted'];
  return card('Team pipeline', table(headers, rows, 'No open deals.', [2, 3, 4]));
}

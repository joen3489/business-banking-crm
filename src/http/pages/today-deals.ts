import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { MANAGERS } from '../../commands/shared.ts';
import { addDays } from '../../domain/key-dates.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { card, pill } from './layout-widgets.ts';
import { daysUntil, emptyRow } from './record-layout.ts';
import { moneyCell, table } from './widgets.ts';

const ATTENTION_LIMIT = 10;
const CLOSE_SOON_DAYS = 14;
const QUIET_DAYS = 21;
const STALE_STAGE_DAYS = 30;
const TEAM_PER_BANKER = 5;

export type DealTotals = { count: number; amount: number; weighted: number };

const TOTALS = `count(*) AS count, COALESCE(SUM(amount_cents), 0) AS amount,
  COALESCE(CAST(ROUND(SUM(COALESCE(amount_cents, 0) * probability_bps / 10000.0)) AS INTEGER), 0)
    AS weighted`;

/** A user's open deals: how many, their amount, and the amount weighted by stage probability. */
export function openDealTotals(db: DatabaseSync, sight: Sight, ownerId: string): DealTotals {
  return db
    .prepare(
      `SELECT ${TOTALS} FROM deals d
       WHERE d.status = 'open' AND d.owner_id = ? AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(ownerId) as DealTotals;
}

/** A user's deals won in the month of `today`, with the amount they closed for. */
export function wonThisMonth(db: DatabaseSync, sight: Sight, ownerId: string, today: string) {
  const monthStart = `${today.slice(0, 7)}-01`;
  const nextMonthStart = `${addDays(monthStart, 31).slice(0, 7)}-01`;
  return db
    .prepare(
      `SELECT count(*) AS count, COALESCE(SUM(COALESCE(closed_amount_cents, amount_cents)), 0) AS amount
       FROM deals d
       WHERE d.status = 'won' AND d.owner_id = ? AND d.closed_on >= ? AND d.closed_on < ?
         AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(ownerId, monthStart, nextMonthStart) as { count: number; amount: number };
}

type AttentionDeal = {
  id: string;
  name: string;
  company_id: string;
  company_name: string;
  expected_close_on: string | null;
  stage_entered_at: string;
  created_at: string;
  last_activity: string | null;
  owner_id?: string | null;
  owner_name?: string | null;
};

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** Why a deal needs attention, from its close date, last activity and time in stage. */
export function attentionReasons(deal: AttentionDeal, today: string): string[] {
  const reasons: string[] = [];
  const close = deal.expected_close_on;
  if (close && close <= addDays(today, CLOSE_SOON_DAYS)) {
    const days = daysUntil(today, close);
    reasons.push(
      days < 0
        ? `Expected close ${plural(-days, 'day')} ago`
        : `Expected close in ${plural(days, 'day')}`,
    );
  }
  const quiet = daysUntil((deal.last_activity ?? deal.created_at).slice(0, 10), today);
  if (quiet >= QUIET_DAYS) {
    reasons.push(deal.last_activity ? `No activity in ${plural(quiet, 'day')}` : 'No activity yet');
  }
  const inStage = daysUntil(deal.stage_entered_at.slice(0, 10), today);
  if (inStage > STALE_STAGE_DAYS) {
    reasons.push(`In stage ${plural(inStage, 'day')}`);
  }
  return reasons;
}

/** Open deals the viewer can see: one owner's, or with no owner given everyone's. */
function openDealsOf(db: DatabaseSync, sight: Sight, ownerId?: string): AttentionDeal[] {
  const ownerClause = ownerId ? 'AND d.owner_id = ?' : '';
  return db
    .prepare(
      `SELECT d.id, d.name, d.company_id, c.legal_name AS company_name, d.expected_close_on,
              d.stage_entered_at, d.created_at, d.owner_id, u.display_name AS owner_name,
              (SELECT max(a.occurred_at) FROM activities a
                 JOIN activity_links l ON l.activity_id = a.id
                WHERE l.deal_id = d.id AND a.hidden_at IS NULL
                  AND ${visibleSql(sight, 'activities', 'a')}) AS last_activity
       FROM deals d JOIN companies c ON c.id = d.company_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.status = 'open' ${ownerClause} AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY d.name COLLATE NOCASE, d.id`,
    )
    .all(...(ownerId ? [ownerId] : [])) as AttentionDeal[];
}

type Flagged = { deal: AttentionDeal; reasons: string[] };

function attentionItem({ deal, reasons }: Flagged): SafeHtml {
  return html`<li>
    ${pill('Deal', 'warn')}
    <span class="attention-text"
      ><a class="attention-title" href="${dealPath(deal.id)}">${deal.name}</a>
      <div class="sub">
        <a href="${companyPath(deal.company_id)}">${deal.company_name}</a>: ${reasons.join('; ')}
      </div></span
    >
  </li>`;
}

/** A manager's flagged deals, one block per banker, each linking to that banker's filtered list. */
function teamAttention(flagged: Flagged[]): SafeHtml {
  const byOwner = new Map<string, Flagged[]>();
  for (const entry of flagged) {
    const key = entry.deal.owner_id ?? 'unassigned';
    byOwner.set(key, [...(byOwner.get(key) ?? []), entry]);
  }
  const groups = [...byOwner.entries()].sort(([, left], [, right]) =>
    (left[0]?.deal.owner_name ?? '\uffff').localeCompare(right[0]?.deal.owner_name ?? '\uffff'),
  );
  const blocks = groups.map(([owner, entries]) => {
    const shown = entries
      .sort((left, right) => right.reasons.length - left.reasons.length)
      .slice(0, TEAM_PER_BANKER);
    const href = `/deals?owner=${encodeURIComponent(owner)}&attention=1`;
    const name = entries[0]?.deal.owner_name ?? 'Unassigned';
    return html`<h3><a href="${href}">${name} (${entries.length})</a></h3>
      <ul class="attention">
        ${shown.map(attentionItem)}
      </ul>`;
  });
  return card(
    `Deals needing attention (${flagged.length})`,
    html`${blocks}
      <p class="card-link"><a href="/deals?attention=1">All deals needing attention</a></p>`,
  );
}

/**
 * The user's open deals that are due to close, gone quiet or stuck in a stage. A manager sees
 * every deal in their line, by banker; a banker sees their own.
 */
export function dealsAttentionSection(db: DatabaseSync, actor: Actor, today: string) {
  if ((MANAGERS as readonly string[]).includes(actor.role)) {
    const all = openDealsOf(db, sightOf(db, actor))
      .map((deal) => ({ deal, reasons: attentionReasons(deal, today) }))
      .filter((entry) => entry.reasons.length > 0);
    return all.length === 0
      ? emptyRow('Deals needing attention: none right now.')
      : teamAttention(all);
  }
  const flagged = openDealsOf(db, sightOf(db, actor), actor.id)
    .map((deal) => ({ deal, reasons: attentionReasons(deal, today) }))
    .filter((entry) => entry.reasons.length > 0)
    .sort((left, right) => right.reasons.length - left.reasons.length)
    .slice(0, ATTENTION_LIMIT);
  if (flagged.length === 0) {
    return emptyRow('Deals needing attention: none right now.');
  }
  const items = flagged.map(
    ({ deal, reasons }) =>
      html`<li>
        ${pill('Deal', 'warn')}
        <span class="attention-text"
          ><a class="attention-title" href="${dealPath(deal.id)}">${deal.name}</a>
          <div class="sub">
            <a href="${companyPath(deal.company_id)}">${deal.company_name}</a>:
            ${reasons.join('; ')}
          </div></span
        >
      </li>`,
  );
  return card(
    `Deals needing attention (${flagged.length})`,
    html`<ul class="attention">
      ${items}
    </ul>`,
  );
}

type OwnerTotals = DealTotals & { owner_id: string | null; owner_name: string | null };

/** Managers: open deals by owner, with Unassigned linking to its filtered deal list. */
export function teamPipelineSection(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  if (!(MANAGERS as readonly string[]).includes(actor.role)) {
    return '';
  }
  const owners = db
    .prepare(
      `SELECT d.owner_id, u.display_name AS owner_name, ${TOTALS}
       FROM deals d LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.status = 'open' AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}
       GROUP BY d.owner_id ORDER BY d.owner_id IS NULL, u.display_name COLLATE NOCASE`,
    )
    .all() as OwnerTotals[];
  const rows = owners.map((owner) => {
    const href = owner.owner_id
      ? `/deals?owner=${encodeURIComponent(owner.owner_id)}`
      : '/deals?owner=unassigned';
    return html`<tr>
      <td><a href="${href}">${owner.owner_name ?? 'Unassigned'}</a></td>
      <td>${owner.count}</td>
      <td>${moneyCell(owner.amount)}</td>
      <td>${formatCents(owner.weighted)}</td>
    </tr>`;
  });
  const headers = ['Owner', 'Open deals', 'Amount', 'Weighted'];
  return card('Team pipeline', table(headers, rows, 'No open deals.', [2, 3, 4]));
}

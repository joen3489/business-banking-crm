import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { lastTouchSql } from '../../domain/last-contact.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { teamClause } from '../../reports/team.ts';
import { MANAGERS } from '../../commands/shared.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { card, pill } from './layout-widgets.ts';
import { emptyRow } from './record-layout.ts';
import { openFormLink } from './record-bar.ts';
import { tip } from './tip.ts';
import { STAGE_RULE_COLUMNS, classifyDeal } from './today-deals.ts';
import type { AttentionDeal, DealGroup } from './today-deals.ts';

const ATTENTION_LIMIT = 10;
const TEAM_PER_BANKER = 5;

/** Open deals the viewer can see: one owner's, or with no owner given everyone's. */
function openDealsOf(
  db: DatabaseSync,
  sight: Sight,
  ownerId?: string,
  teamId?: string,
): AttentionDeal[] {
  const team = teamClause(db, teamId, 'd');
  const ownerClause = `${ownerId ? 'AND d.owner_id = ?' : ''} ${team ? `AND ${team}` : ''}`;
  return db
    .prepare(
      `SELECT d.id, d.name, d.company_id, c.legal_name AS company_name, d.expected_close_on,
              d.next_step, d.stage_entered_at, d.created_at, d.owner_id,
              u.display_name AS owner_name,
              ${STAGE_RULE_COLUMNS},
              ${lastTouchSql('d.id', sight)} AS last_activity
       FROM deals d JOIN companies c ON c.id = d.company_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.status = 'open' ${ownerClause} AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY d.name COLLATE NOCASE, d.id`,
    )
    .all(...(ownerId ? [ownerId] : [])) as AttentionDeal[];
}

/** How many open deals in the team (and below) the viewer sees would be listed as stuck on Today. */
export function stuckDealCount(db: DatabaseSync, sight: Sight, teamId: string, today: string) {
  return flaggedIn(openDealsOf(db, sight, undefined, teamId), 'stuck', today).length;
}

export type Flagged = { deal: AttentionDeal; reasons: string[] };

function flaggedIn(deals: AttentionDeal[], group: DealGroup, today: string): Flagged[] {
  return deals
    .map((deal) => ({ deal, ...classifyDeal(deal, today) }))
    .filter((entry) => entry.group === group)
    .map(({ deal, reasons }) => ({ deal, reasons }));
}

export const STUCK_RULE =
  'A deal is stuck when it has no activity in 21 days, has sat in its stage over 30 days, has no next step, or is past its expected close. A stage can set its own number of days, and a deal younger than that is never stuck.';

/** "Log a call" and "Set next step": the deal page with that form open. */
function stuckActions(deal: AttentionDeal, actor: Actor): SafeHtml | '' {
  if (actor.role === 'analyst') {
    return '';
  }
  const base = dealPath(deal.id);
  return html`<div class="attention-actions">
    ${openFormLink(base, 'log-call', 'Log a call')} ${openFormLink(base, 'edit', 'Set next step')}
  </div>`;
}

function attentionItem({ deal, reasons }: Flagged, showOwner = false, actor?: Actor): SafeHtml {
  const owner = showOwner ? ` (${deal.owner_name ?? 'Unassigned'})` : '';
  const flag = actor ? pill('Stuck', 'warn') : pill('Deal', 'warn');
  return html`<li>
    ${flag}
    <span class="attention-text"
      ><a class="attention-title" href="${dealPath(deal.id)}">${deal.name}</a>
      <div class="sub">
        <a href="${companyPath(deal.company_id)}">${deal.company_name}</a>${owner}:
        ${reasons.join('; ')}
      </div></span
    >
    ${actor ? stuckActions(deal, actor) : ''}
  </li>`;
}

/** The Stuck card: the same markup as `card`, with the rule as a tip beside the heading. */
function stuckCard(count: number, body: SafeHtml): SafeHtml {
  return html`<section class="card">
    <h2>${tip(`Stuck (${count})`, STUCK_RULE, 'Stuck')}</h2>
    <div class="card-body">${body}</div>
  </section>`;
}

/** A manager's stuck deals, one block per banker, each linking to that banker's filtered list. */
function teamStuck(flagged: Flagged[], actor: Actor): SafeHtml {
  const byOwner = new Map<string, Flagged[]>();
  for (const entry of flagged) {
    const key = entry.deal.owner_id ?? 'unassigned';
    byOwner.set(key, [...(byOwner.get(key) ?? []), entry]);
  }
  const groups = [...byOwner.entries()].sort(([, left], [, right]) =>
    (left[0]?.deal.owner_name ?? '￿').localeCompare(right[0]?.deal.owner_name ?? '￿'),
  );
  const blocks = groups.map(([owner, entries]) => {
    const shown = entries
      .sort((left, right) => right.reasons.length - left.reasons.length)
      .slice(0, TEAM_PER_BANKER);
    const href = `/deals?owner=${encodeURIComponent(owner)}&attention=1`;
    const name = entries[0]?.deal.owner_name ?? 'Unassigned';
    const prepare =
      owner === 'unassigned'
        ? ''
        : html` <a class="small" href="/pipeline?owner=${encodeURIComponent(owner)}"
            >Prepare for 1:1</a
          >`;
    return html`<h3><a href="${href}">${name} (${entries.length})</a>${prepare}</h3>
      <ul class="attention">
        ${shown.map((entry) => attentionItem(entry, false, actor))}
      </ul>`;
  });
  return stuckCard(
    flagged.length,
    html`${blocks}
      <p class="card-link"><a href="/deals?attention=1">All deals needing attention</a></p>`,
  );
}

function isManager(actor: Actor): boolean {
  return (MANAGERS as readonly string[]).includes(actor.role);
}

/** The user's own deals Today lists as stuck, the most reasons first. */
export function ownStuckDeals(db: DatabaseSync, actor: Actor, today: string): Flagged[] {
  const deals = openDealsOf(db, sightOf(db, actor), actor.id);
  return flaggedIn(deals, 'stuck', today).sort(
    (left, right) => right.reasons.length - left.reasons.length,
  );
}

/** Deals with no recent activity, no next step, too long in a stage or past their close date. */
export function stuckDealsSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  const manager = isManager(actor);
  const deals = openDealsOf(db, sightOf(db, actor), manager ? undefined : actor.id);
  const stuck = flaggedIn(deals, 'stuck', today);
  if (stuck.length === 0) {
    return emptyRow('Stuck: none right now.');
  }
  if (manager) {
    return teamStuck(stuck, actor);
  }
  const shown = stuck
    .sort((left, right) => right.reasons.length - left.reasons.length)
    .slice(0, ATTENTION_LIMIT);
  return stuckCard(
    stuck.length,
    html`<ul class="attention">
      ${shown.map((entry) => attentionItem(entry, false, actor))}
    </ul>`,
  );
}

/** Deals expected to close within 14 days that are not stuck, soonest first. */
export function closingSoonSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  const manager = isManager(actor);
  const deals = openDealsOf(db, sightOf(db, actor), manager ? undefined : actor.id);
  const closing = flaggedIn(deals, 'closing', today).sort((left, right) =>
    (left.deal.expected_close_on ?? '').localeCompare(right.deal.expected_close_on ?? ''),
  );
  if (closing.length === 0) {
    return emptyRow('Closing soon: nothing is due to close in the next 14 days.');
  }
  const shown = closing.slice(0, ATTENTION_LIMIT).map((entry) => attentionItem(entry, manager));
  return card(
    `Closing soon (${closing.length})`,
    html`<ul class="attention">
      ${shown}
    </ul>`,
  );
}

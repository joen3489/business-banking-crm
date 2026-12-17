import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { CONTACT_DEALS_SQL } from './deal-data.ts';
import { describeEvent } from './deal-events-data.ts';
import type { HistoryRow } from './deal-events-data.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { dealPath } from '../paths.ts';
import { subline } from './record-layout.ts';
import { systemActorName } from './record-changes.ts';

export type ShowMode = 'all' | 'activities' | 'history';
export const SHOW_MODES: ShowMode[] = ['activities', 'all', 'history'];

export function eventHtml(event: HistoryRow, showDeal: boolean, when: SafeHtml): SafeHtml {
  const by = event.human ? event.actor_name : systemActorName(event.actor_name);
  const deal = showDeal ? html`<a href="${dealPath(event.deal_id)}">${event.deal_name}</a>: ` : '';
  return html`<li class="timeline-item timeline-event">
    <span class="timeline-icon">${icon('briefcase')}</span>
    <div class="timeline-main">
      <div class="timeline-head">${deal}${describeEvent(event)}</div>
      ${subline(html`${when} · ${by} · Deal history`)}
    </div>
  </li>`;
}

const SHOW_LABELS: Record<ShowMode, string> = {
  all: 'All',
  activities: 'Activities',
  history: 'Deal history',
};

export function showChips(base: string, current: ShowMode): SafeHtml {
  const chips = SHOW_MODES.map((mode) => {
    const query = mode === 'activities' ? '' : `?show=${mode}`;
    return html`<a href="${base}${query}#timeline" aria-current="${mode === current}"
      >${SHOW_LABELS[mode]}</a
    >`;
  });
  return html`<p class="timeline-chips">${chips}</p>`;
}

/**
 * Deal history for a timeline, newest first: the events of one deal (`deal`) or of every deal a
 * contact is on (`contact`). Only deals the `sight` can see contribute, so a contact's timeline
 * never shows another team's stage moves, amounts or deal names.
 */
export function visibleDealEvents(
  db: DatabaseSync,
  sight: Sight,
  scope: { deal: string } | { contact: string },
  page: { before?: [string, string] | null; limit: number },
): HistoryRow[] {
  const params: (string | number)[] = [];
  let where = 'e.deal_id = ?';
  if ('deal' in scope) {
    params.push(scope.deal);
  } else {
    where = `e.deal_id IN (${CONTACT_DEALS_SQL})`;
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
       WHERE ${where} AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY e.at DESC, e.id DESC LIMIT ${page.limit}`,
    )
    .all(...params) as HistoryRow[];
}

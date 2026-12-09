import { describeEvent } from './deal-data.ts';
import type { HistoryRow } from './deal-data.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { dealPath } from '../paths.ts';
import { subline } from './record-layout.ts';
import { systemActorName } from './record-changes.ts';

export type ShowMode = 'all' | 'activities' | 'history';
export const SHOW_MODES: ShowMode[] = ['all', 'activities', 'history'];

export function eventHtml(event: HistoryRow, showDeal: boolean, when: string): SafeHtml {
  const by = event.human ? event.actor_name : systemActorName(event.actor_name);
  const deal = showDeal ? html`<a href="${dealPath(event.deal_id)}">${event.deal_name}</a>: ` : '';
  return html`<li class="timeline-item timeline-event">
    <span class="timeline-icon">${icon('briefcase')}</span>
    <div class="timeline-main">
      <div class="timeline-head">${deal}${describeEvent(event)}</div>
      ${subline(`${when} · ${by} · Deal history`)}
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
    const query = mode === 'all' ? '' : `?show=${mode}`;
    return html`<a href="${base}${query}#timeline" aria-current="${mode === current}"
      >${SHOW_LABELS[mode]}</a
    >`;
  });
  return html`<p class="timeline-chips">${chips}</p>`;
}

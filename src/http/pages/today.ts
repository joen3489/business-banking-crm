import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { cardActionLabel } from '../card-wording.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { undoNotice } from './task-widgets.ts';
import { goalsTodaySection } from './goals-today.ts';
import { keyDatesSection } from './key-dates.ts';
import { nextMeetingSection } from './today-meeting.ts';
import { todaySections } from './panels.ts';
import type { TodaySection } from './panels.ts';
import { closingSoonSection, stuckDealsSection } from './today-attention.ts';
import { teamPipelineSection } from './today-deals.ts';
import { viewFor } from './today-scope.ts';
import type { TodayView } from './today-scope.ts';
import { dueTodaySection, overdueSection, statTilesSection } from './today-sections.ts';

/** The class a section's block carries, so the phone style sheet can order it. */
const BLOCK_NAMES = new Map<TodaySection, string>([
  [statTilesSection, 'tiles'],
  [goalsTodaySection, 'goals'],
  [nextMeetingSection, 'next'],
  [overdueSection, 'overdue'],
  [dueTodaySection, 'due'],
  [stuckDealsSection, 'stuck'],
  [closingSoonSection, 'closing'],
]);

/** On the team view the team's pipeline and key dates come straight after the tiles. */
function inViewOrder(view: TodayView): TodaySection[] {
  if (view.scope === 'mine') {
    return todaySections;
  }
  const early = [statTilesSection, goalsTodaySection, teamPipelineSection, keyDatesSection];
  return [...early, ...todaySections.filter((section) => !early.includes(section))];
}

function block(section: TodaySection, content: SafeHtml): SafeHtml {
  const name = BLOCK_NAMES.get(section) ?? 'more';
  return html`<div class="today-block b-${name}">${content}</div>`;
}

/** The banker's home page: every registered Today section, in order. */
export function todayPage(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  doneTaskId: string | null = null,
  view: TodayView = viewFor(actor, null),
): SafeHtml {
  const sections = inViewOrder(view).flatMap((section) => {
    const content = section(db, actor, today, view);
    return content === '' ? [] : [block(section, content)];
  });
  const body =
    sections.length > 0
      ? sections
      : card('Getting started', html`<p>Your pipeline, tasks and key dates will appear here.</p>`);
  const header = pageHeader('Today', `Welcome, ${actor.name}`, newRelationship(actor));
  return layout(
    'Today',
    html`${header} ${undoNotice(db, actor, today, doneTaskId)}
      <div class="today-queue scope-${view.scope}">${body}</div>`,
  );
}

function newRelationship(actor: Actor): SafeHtml[] | undefined {
  return actor.role === 'analyst'
    ? undefined
    : [
        html`<a class="button" href="/cards/new">${cardActionLabel()}</a>`,
        html`<a class="button primary" href="/relationships/new">New relationship</a>`,
      ];
}

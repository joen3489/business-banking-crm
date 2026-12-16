import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { cardActionLabel } from '../card-wording.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { undoNotice } from './task-widgets.ts';
import { todaySections } from './panels.ts';
import type { TodayEntry } from './panels.ts';
import { audienceOf, viewFor } from './today-scope.ts';
import type { TodayView } from './today-scope.ts';

/** The registered sections this person sees; on the team view, the ranked team sections lead. */
function inViewOrder(actor: Actor, view: TodayView): TodayEntry[] {
  const audience = audienceOf(actor, view);
  const shown = todaySections.filter((entry) => entry.for.includes(audience));
  if (audience !== 'team') {
    return shown;
  }
  const ranked = shown
    .filter((entry) => entry.teamRank !== undefined)
    .sort((left, right) => (left.teamRank ?? 0) - (right.teamRank ?? 0));
  return [...ranked, ...shown.filter((entry) => entry.teamRank === undefined)];
}

function block(entry: TodayEntry, content: SafeHtml): SafeHtml {
  return html`<div class="today-block b-${entry.name}">${content}</div>`;
}

/** The banker's home page: every registered Today section, in order. */
export function todayPage(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  doneTaskId: string | null = null,
  view: TodayView = viewFor(actor, null),
): SafeHtml {
  const sections = inViewOrder(actor, view).flatMap((entry) => {
    const content = entry.section(db, actor, today, view);
    return content === '' ? [] : [block(entry, content)];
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

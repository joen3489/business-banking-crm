import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { undoNotice } from './task-widgets.ts';
import { todaySections } from './panels.ts';

/** The banker's home page: every registered Today section, in order. */
export function todayPage(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  doneTaskId: string | null = null,
): SafeHtml {
  const sections = todaySections.map((section) => section(db, actor, today));
  const body = sections.some((section) => section !== '')
    ? sections
    : card('Getting started', html`<p>Your pipeline, tasks and key dates will appear here.</p>`);
  return layout(
    'Today',
    html`${pageHeader('Today', `Welcome, ${actor.name}`)}
    ${undoNotice(db, actor, today, doneTaskId)} ${body}`,
  );
}

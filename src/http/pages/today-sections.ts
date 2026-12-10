import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { addDays } from '../../domain/key-dates.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { taskPath } from '../paths.ts';
import { card, statTiles } from './layout-widgets.ts';
import { openDealTotals, wonThisMonth } from './today-deals.ts';
import { OPEN_ORDER, TASK_SELECT } from './task-data.ts';
import type { TaskListRow } from './task-data.ts';
import { completeForm, dueCell, relatedLinks } from './task-widgets.ts';

const MY_TASKS_LIMIT = 12;
const MY_TASKS_DAYS = 7;

function taskCounts(db: DatabaseSync, ownerId: string, today: string) {
  return db
    .prepare(
      `SELECT COALESCE(SUM(due_on < ?), 0) AS overdue, COALESCE(SUM(due_on = ?), 0) AS due_today
       FROM tasks WHERE status = 'open' AND owner_id = ?`,
    )
    .get(today, today, ownerId) as { overdue: number; due_today: number };
}

/** The signed-in user's pipeline and task figures. */
export function statTilesSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  const open = openDealTotals(db, actor.id);
  const won = wonThisMonth(db, actor.id, today);
  const tasks = taskCounts(db, actor.id, today);
  return statTiles([
    {
      label: 'Open deals',
      value: open.count,
      note: formatCents(open.amount),
      href: '/deals?owner=mine',
    },
    { label: 'Weighted pipeline', value: formatCents(open.weighted) },
    { label: 'Won this month', value: won.count, note: `${formatCents(won.amount)} closed` },
    {
      label: 'Overdue tasks',
      value: tasks.overdue,
      note: tasks.overdue ? 'Needs attention' : undefined,
      warn: tasks.overdue > 0,
      bad: true,
      href: '/tasks',
    },
    { label: 'Due today', value: tasks.due_today, href: '/tasks' },
  ]);
}

/** The user's open tasks that are overdue or due within a week, soonest first. */
export function myTasksSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  const tasks = db
    .prepare(
      `${TASK_SELECT} WHERE t.status = 'open' AND t.owner_id = ? AND t.due_on <= ?
       ${OPEN_ORDER} LIMIT ${MY_TASKS_LIMIT}`,
    )
    .all(actor.id, addDays(today, MY_TASKS_DAYS)) as TaskListRow[];
  const items = tasks.map(
    (task) =>
      html`<li>
        ${completeForm(task, actor)}
        <span class="attention-text"
          ><a class="attention-title" href="${taskPath(task.id)}">${task.title}</a>
          <div class="sub">${relatedLinks(task)}</div></span
        >
        ${dueCell(task, today)}
      </li>`,
  );
  const body = items.length
    ? html`<ul class="attention">
        ${items}
      </ul>`
    : html`<p class="muted">Nothing is due in the next week.</p>`;
  return card(
    'My tasks',
    html`${body}
      <p class="card-link"><a href="/tasks">All tasks</a></p>`,
  );
}

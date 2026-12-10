import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { mayManageTask } from '../../commands/tasks.ts';
import { addDays } from '../../domain/key-dates.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { taskPath } from '../paths.ts';
import { card, statTiles } from './layout-widgets.ts';
import { emptyRow } from './record-layout.ts';
import { formParts } from './widgets.ts';
import type { Option } from './widgets.ts';
import { openDealTotals, wonThisMonth } from './today-deals.ts';
import { OPEN_ORDER, taskSelect } from './task-data.ts';
import type { TaskListRow } from './task-data.ts';
import { completeForm, dueCell, relatedLinks } from './task-widgets.ts';

const UPCOMING_DAYS = 7;

function taskCounts(db: DatabaseSync, sight: Sight, ownerId: string, today: string) {
  return db
    .prepare(
      `SELECT COALESCE(SUM(due_on < ?), 0) AS overdue, COALESCE(SUM(due_on = ?), 0) AS due_today
       FROM tasks t WHERE t.status = 'open' AND t.owner_id = ? AND ${visibleSql(sight, 'tasks', 't')}`,
    )
    .get(today, today, ownerId) as { overdue: number; due_today: number };
}

/** The signed-in user's pipeline and task figures. */
export function statTilesSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  const sight = sightOf(db, actor);
  const open = openDealTotals(db, sight, actor.id);
  const won = wonThisMonth(db, sight, actor.id, today);
  const tasks = taskCounts(db, sight, actor.id, today);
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

const SNOOZE_OPTIONS: Option[] = [
  ['tomorrow', 'Tomorrow'],
  ['next_week', 'Next week'],
];

function snoozeForm(task: TaskListRow, actor: Actor): SafeHtml | '' {
  if (!mayManageTask(actor, task)) {
    return '';
  }
  const action = taskPath(task.id, '/snooze');
  const parts = formParts(action, [], task.version);
  const choices = SNOOZE_OPTIONS.map(
    ([value, text]) => html`<option value="${value}">${text}</option>`,
  );
  const selectId = `snooze-${task.id}`;
  return html`<form class="snooze-form" method="post" action="${action}">
    ${parts.hidden}
    <div class="snooze-group">
      <label class="visually-hidden" for="${selectId}">Snooze until</label>
      <select id="${selectId}" name="until">
        ${choices}
      </select>
      <button type="submit" class="small">Snooze</button>
    </div>
  </form>`;
}

function queueRow(task: TaskListRow, actor: Actor, today: string): SafeHtml {
  return html`<li>
    ${completeForm(task, actor)}
    <span class="attention-text"
      ><a class="attention-title" href="${taskPath(task.id)}">${task.title}</a>
      <div class="sub">${relatedLinks(task)}</div></span
    >
    ${dueCell(task, today)} ${snoozeForm(task, actor)}
  </li>`;
}

type Queue = { title: string; empty: string; where: string; params: string[] };

function queueSection(db: DatabaseSync, actor: Actor, today: string, queue: Queue): SafeHtml {
  const tasks = db
    .prepare(
      `${taskSelect(sightOf(db, actor))} WHERE t.status = 'open' AND t.owner_id = ? AND ${queue.where} ${OPEN_ORDER}`,
    )
    .all(actor.id, ...queue.params) as TaskListRow[];
  if (tasks.length === 0) {
    return emptyRow(queue.empty);
  }
  const items = tasks.map((task) => queueRow(task, actor, today));
  return card(
    `${queue.title} (${tasks.length})`,
    html`<ul class="attention">
      ${items}
    </ul>`,
  );
}

/** The user's open tasks due before today, oldest first. */
export function overdueSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  return queueSection(db, actor, today, {
    title: 'Overdue',
    empty: 'Overdue: nothing is overdue.',
    where: 't.due_on < ?',
    params: [today],
  });
}

/** The user's open tasks due today. */
export function dueTodaySection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  return queueSection(db, actor, today, {
    title: 'Due today',
    empty: 'Due today: nothing is due today.',
    where: 't.due_on = ?',
    params: [today],
  });
}

/** The user's open tasks due in the next seven days, soonest first. */
export function upcomingSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  return queueSection(db, actor, today, {
    title: 'Upcoming this week',
    empty: 'Upcoming this week: nothing is due in the next week.',
    where: 't.due_on > ? AND t.due_on <= ?',
    params: [today, addDays(today, UPCOMING_DAYS)],
  });
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { mayManageTask } from '../../commands/tasks.ts';
import { addDays } from '../../domain/key-dates.ts';
import { formatTileDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { taskPath } from '../paths.ts';
import { card, isZero, statTiles } from './layout-widgets.ts';
import type { StatTile } from './layout-widgets.ts';
import { foldCard } from './phone-fold.ts';
import { emptyRow } from './record-layout.ts';
import { formParts } from './widgets.ts';
import type { Option } from './widgets.ts';
import { openDealTotals, wonThisMonth } from './today-deals.ts';
import { WEIGHTED_HINT, teamTiles } from './today-team.ts';
import { MINE_VIEW, isManagerActor, scopeSwitch } from './today-scope.ts';
import type { TodayView } from './today-scope.ts';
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

function personalTiles(db: DatabaseSync, actor: Actor, today: string): StatTile[] {
  const sight = sightOf(db, actor);
  const open = openDealTotals(db, sight, actor.id);
  const won = wonThisMonth(db, sight, actor.id, today);
  const tasks = taskCounts(db, sight, actor.id, today);
  return [
    {
      label: 'Open deals',
      value: open.count,
      note: formatTileDollars(open.amount),
      href: '/deals?owner=mine',
    },
    { label: 'Weighted pipeline', value: formatTileDollars(open.weighted), hint: WEIGHTED_HINT },
    { label: 'Won this month', value: won.count, note: `${formatTileDollars(won.amount)} closed` },
    {
      label: 'Overdue tasks',
      value: tasks.overdue,
      note: tasks.overdue ? 'Needs attention' : undefined,
      warn: tasks.overdue > 0,
      bad: true,
      href: '/tasks',
    },
    { label: 'Due today', value: tasks.due_today, href: '/tasks' },
  ];
}

/**
 * The top tiles. A banker sees their own pipeline and tasks. A manager or admin sees the team's
 * figures by default and can switch to their own; an admin's own view leaves out tiles that read zero.
 */
export function statTilesSection(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view: TodayView = MINE_VIEW,
): SafeHtml {
  const manager = isManagerActor(actor);
  if (manager && view.scope === 'team') {
    return html`${scopeSwitch(view)} ${statTiles(teamTiles(db, actor, today))}`;
  }
  const own = personalTiles(db, actor, today);
  const shown = actor.role === 'admin' ? own.filter((tile) => !isZero(tile.value)) : own;
  const tiles = shown.length > 0 ? statTiles(shown) : '';
  return manager ? html`${scopeSwitch(view)} ${tiles}` : statTiles(shown);
}

const SNOOZE_OPTIONS: Option[] = [
  ['tomorrow', 'Tomorrow'],
  ['next_week', 'Next week'],
];

export function snoozeForm(task: TaskListRow, actor: Actor): SafeHtml | '' {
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

type Queue = { title: string; empty: string; where: string; params: string[]; fold?: boolean };

/** The user's own open tasks matching a Today queue's rule, in the order Today lists them. */
function queueTasks(db: DatabaseSync, actor: Actor, queue: Pick<Queue, 'where' | 'params'>) {
  return db
    .prepare(
      `${taskSelect(sightOf(db, actor))} WHERE t.status = 'open' AND t.owner_id = ? AND ${queue.where} ${OPEN_ORDER}`,
    )
    .all(actor.id, ...queue.params) as TaskListRow[];
}

const OVERDUE_RULE = { where: 't.due_on < ?' };
const DUE_TODAY_RULE = { where: 't.due_on = ?' };

/** The tasks the Overdue block lists: the user's open tasks due before `today`. */
export function overdueTasks(db: DatabaseSync, actor: Actor, today: string): TaskListRow[] {
  return queueTasks(db, actor, { ...OVERDUE_RULE, params: [today] });
}

/** The tasks the Due today block lists. */
export function dueTodayTasks(db: DatabaseSync, actor: Actor, today: string): TaskListRow[] {
  return queueTasks(db, actor, { ...DUE_TODAY_RULE, params: [today] });
}

function queueSection(db: DatabaseSync, actor: Actor, today: string, queue: Queue): SafeHtml {
  const tasks = queueTasks(db, actor, queue);
  if (tasks.length === 0) {
    return emptyRow(queue.empty);
  }
  const items = tasks.map((task) => queueRow(task, actor, today));
  const list = html`<ul class="attention">
    ${items}
  </ul>`;
  const title = `${queue.title} (${tasks.length})`;
  return queue.fold ? foldCard(title, list) : card(title, list);
}

/** The user's open tasks due before today, oldest first. */
export function overdueSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  return queueSection(db, actor, today, {
    title: 'Overdue',
    empty: 'Overdue: nothing is overdue.',
    ...OVERDUE_RULE,
    params: [today],
  });
}

/** The user's open tasks due today. */
export function dueTodaySection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  return queueSection(db, actor, today, {
    title: 'Due today',
    empty: 'Due today: nothing is due today.',
    ...DUE_TODAY_RULE,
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
    fold: true,
  });
}

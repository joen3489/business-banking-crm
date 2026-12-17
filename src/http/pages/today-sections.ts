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
import { card, isZero, pill, statTiles, tileMoney } from './layout-widgets.ts';
import type { StatTile } from './layout-widgets.ts';
import { foldCard } from './phone-fold.ts';
import { daysUntil, emptyRow } from './record-layout.ts';
import { formParts } from './widgets.ts';
import type { Option } from './widgets.ts';
import { openDealTotals, wonThisMonth } from './today-deals.ts';
import { WEIGHTED_HINT, teamTiles } from './today-team.ts';
import { goalTiles } from './goals-today.ts';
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

const OPEN_HINT = 'Your deals that are not won or lost; the amount requested in total.';
const WON_HINT = 'Deals marked won this month, at the amount they closed for.';

/** The banker's figures in the order Today shows them: tasks, pipeline, then goals and the rest. */
function personalTiles(db: DatabaseSync, actor: Actor, today: string): StatTile[] {
  const sight = sightOf(db, actor);
  const open = openDealTotals(db, sight, actor.id);
  const won = wonThisMonth(db, sight, actor.id, today);
  const tasks = taskCounts(db, sight, actor.id, today);
  const goals = goalTiles(db, actor, today, MINE_VIEW);
  const wonTile = {
    label: 'Won this month',
    value: won.count,
    note: `${formatTileDollars(won.amount)} closed`,
    hint: WON_HINT,
  };
  return [
    {
      label: 'Overdue tasks',
      value: tasks.overdue,
      note: tasks.overdue ? 'Needs attention' : undefined,
      warn: tasks.overdue > 0,
      bad: true,
      hint: 'Your open tasks past their due date.',
      href: '/tasks',
    },
    {
      label: 'Due today',
      value: tasks.due_today,
      hint: 'Your open tasks due today.',
      href: '/tasks',
    },
    {
      label: 'Open deals',
      value: open.count,
      note: formatTileDollars(open.amount),
      hint: OPEN_HINT,
      href: '/deals?owner=mine',
    },
    { label: 'Weighted pipeline', ...tileMoney(open.weighted), hint: WEIGHTED_HINT },
    ...withWon(goals, wonTile),
  ];
}

/** Booked against the quarter's goal leads; won this month follows it, ahead of the other goal tiles. */
function withWon(goals: StatTile[], won: StatTile): StatTile[] {
  const lead = goals.filter((tile) => tile.label.startsWith('Booked')).slice(0, 1);
  return [...lead, won, ...goals.filter((tile) => !lead.includes(tile))];
}

/** Every figure for this view, in order; an admin's own view leaves out the ones that read zero. */
function todayTiles(db: DatabaseSync, actor: Actor, today: string, view: TodayView): StatTile[] {
  if (isManagerActor(actor) && view.scope === 'team') {
    const team = teamTiles(db, actor, today);
    const goals = goalTiles(db, actor, today, view);
    return [team.open, team.weighted, ...withWon(goals, team.won), ...team.activity];
  }
  const own = personalTiles(db, actor, today);
  return actor.role === 'admin' ? own.filter((tile) => !isZero(tile.value)) : own;
}

const ROW_SIZE = 5;

/**
 * The top row of five tiles. A banker sees their own tasks and pipeline. A manager or admin sees the
 * team's figures by default and can switch to their own. Figures past the fifth go to the strip.
 */
export function statTilesSection(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view: TodayView = MINE_VIEW,
): SafeHtml | '' {
  const shown = todayTiles(db, actor, today, view).slice(0, ROW_SIZE);
  const tiles = shown.length > 0 ? statTiles(shown) : '';
  return isManagerActor(actor) ? html`${scopeSwitch(view)} ${tiles}` : tiles;
}

function stripItem(tile: StatTile): SafeHtml {
  const note = tile.note ? html` <span class="strip-note">${tile.note}</span>` : '';
  const body = html`<span class="strip-value">${tile.value}</span>
    <span class="strip-label">${tile.label}</span>${note}`;
  return html`<li>${tile.href ? html`<a href="${tile.href}">${body}</a>` : body}</li>`;
}

/** The figures that do not fit the top row, as one compact line under Closing soon. */
export function figureStripSection(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view: TodayView = MINE_VIEW,
): SafeHtml | '' {
  const rest = todayTiles(db, actor, today, view).slice(ROW_SIZE);
  if (rest.length === 0) {
    return '';
  }
  return html`<section class="figure-strip" aria-labelledby="figure-strip-title">
    <h2 id="figure-strip-title">This week and this month</h2>
    <ul>
      ${rest.map(stripItem)}
    </ul>
  </section>`;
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

const OVERDUE_CAP_DAYS = 90;

/** The due pill, capped so a very old task reads "Over 90 days overdue" rather than a long count. */
function queueDue(task: TaskListRow, today: string): SafeHtml | string {
  const late = task.due_on ? -daysUntil(today, task.due_on) : 0;
  return late > OVERDUE_CAP_DAYS ? pill('Over 90 days overdue', 'bad') : dueCell(task, today);
}

function queueRow(task: TaskListRow, actor: Actor, today: string): SafeHtml {
  return html`<li class="queue-row">
    ${completeForm(task, actor)}
    <span class="attention-text"
      ><a class="attention-title" href="${taskPath(task.id)}">${task.title}</a>
      <div class="sub">${relatedLinks(task)}</div></span
    >
    ${queueDue(task, today)} ${snoozeForm(task, actor)}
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

function queueSection(db: DatabaseSync, actor: Actor, today: string, queue: Queue): SafeHtml | '' {
  const tasks = queueTasks(db, actor, queue);
  if (tasks.length === 0) {
    // An analyst's Today is a report desk: an empty task queue says nothing useful there.
    return actor.role === 'analyst' ? '' : emptyRow(queue.empty);
  }
  const items = tasks.map((task) => queueRow(task, actor, today));
  const list = html`<ul class="attention">
    ${items}
  </ul>`;
  const title = `${queue.title} (${tasks.length})`;
  return queue.fold ? foldCard(title, list) : card(title, list);
}

/** The user's open tasks due before today, oldest first. */
export function overdueSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml | '' {
  return queueSection(db, actor, today, {
    title: 'Overdue',
    empty: 'Overdue: nothing is overdue.',
    ...OVERDUE_RULE,
    params: [today],
  });
}

/** The user's open tasks due today. */
export function dueTodaySection(db: DatabaseSync, actor: Actor, today: string): SafeHtml | '' {
  return queueSection(db, actor, today, {
    title: 'Due today',
    empty: 'Due today: nothing is due today.',
    ...DUE_TODAY_RULE,
    params: [today],
  });
}

/** The user's open tasks due in the next seven days, soonest first. */
export function upcomingSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml | '' {
  return queueSection(db, actor, today, {
    title: 'Upcoming this week',
    empty: 'Upcoming this week: nothing is due in the next week.',
    where: 't.due_on > ? AND t.due_on <= ?',
    params: [today, addDays(today, UPCOMING_DAYS)],
    fold: true,
  });
}

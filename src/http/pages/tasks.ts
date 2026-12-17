import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { TASK_TYPES } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { TASK_TABS, groupByDue, listTasks, taskFilters } from './task-data.ts';
import type { TaskFilters, TaskListRow } from './task-data.ts';
import { pageOf, pager, csvQuery } from './paging.ts';
import { TASK_HEADERS, taskRow, typeLabel } from './task-widgets.ts';
import { csvButton, listCard, pageHeader } from './layout-widgets.ts';
import { filterActions, selectField, table, userOptions, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';
import { savedViewBar } from './saved-view-tabs.ts';
import { readSort, sortRows } from './sorting.ts';
import type { SortColumns, SortState, TableSort } from './sorting.ts';

const PRIORITY_OPTIONS: Option[] = [
  ['high', 'High'],
  ['normal', 'Normal'],
  ['low', 'Low'],
];

const EMPTY_TEXT: Record<string, string> = {
  mine: 'You have no open tasks.',
  team: 'No open tasks.',
  created: 'You have not created any open tasks.',
  done: 'Nothing was completed in the last 30 days.',
};

const PRIORITY_RANK: Record<string, number> = { high: 0, normal: 1, low: 2 };

/** The sort keys of the tasks lists. Open tasks default to due date; Done keeps the latest first. */
export const TASK_SORT: SortColumns<TaskListRow> = {
  task: (task) => task.title,
  due: (task) => task.due_on,
  priority: (task) => PRIORITY_RANK[task.priority] ?? 1,
  owner: (task) => task.owner_name,
  completed: (task) => task.completed_at,
};

export function taskDefaultSort(tab: string): SortState {
  return tab === 'done' ? { key: 'completed', dir: 'desc' } : { key: 'due', dir: 'asc' };
}

const TASK_KEYS = [undefined, 'task', 'due', 'priority', 'owner', undefined];

function tabLinks(filters: TaskFilters): SafeHtml {
  const links = TASK_TABS.map(([key, label]) => {
    const current = key === filters.tab ? 'true' : 'false';
    return html`<a href="/tasks?tab=${key}" aria-current="${current}">${label}</a>`;
  });
  return html`<nav class="task-tabs" aria-label="Task lists">${links}</nav>`;
}

function filterForm(db: DatabaseSync, filters: TaskFilters): SafeHtml {
  const owners: Option[] = [['mine', 'Mine'], ['unassigned', 'Unassigned'], ...userOptions(db)];
  return html`<form class="filters" method="get" action="/tasks">
    <input type="hidden" name="tab" value="${filters.tab}" />
    ${selectField('Type', 'type', vocabOptions(TASK_TYPES), filters.type, 'All types')}
    ${selectField('Priority', 'priority', PRIORITY_OPTIONS, filters.priority, 'Any priority')}
    ${selectField('Owner', 'owner', owners, filters.owner, 'Anyone')} ${filterActions()}
  </form>`;
}

function groupedTables(
  tasks: TaskListRow[],
  actor: Actor,
  today: string,
  sort: TableSort,
): SafeHtml {
  const groups = groupByDue(tasks, today).map(
    (group) =>
      html`<h2 class="task-group">${group.label} (${group.tasks.length})</h2>
        ${table(
          TASK_HEADERS,
          group.tasks.map((task) => taskRow(task, actor, today)),
          '',
          [],
          [],
          { sort, className: 'phone-rows', scroll: true },
        )}`,
  );
  return html`${groups}`;
}

export function tasksPage(
  db: DatabaseSync,
  actor: Actor,
  params: URLSearchParams,
  today: string,
): SafeHtml {
  const filters = taskFilters(params);
  const current = readSort(params, TASK_SORT, taskDefaultSort(filters.tab));
  const sorted = sortRows(listTasks(db, filters, sightOf(db, actor), today), TASK_SORT, current);
  const slice = pageOf(sorted, params);
  const tasks = slice.rows;
  const sort = { current, params, keys: TASK_KEYS };
  const grouped = filters.tab !== 'done' && current.key === 'due' && current.dir === 'asc';
  const body =
    !grouped || tasks.length === 0
      ? table(
          TASK_HEADERS,
          tasks.map((task) => taskRow(task, actor, today)),
          EMPTY_TEXT[filters.tab] ?? '',
          [],
          [],
          { sort, className: 'phone-rows', scroll: true },
        )
      : groupedTables(tasks, actor, today, sort);
  const csv = new URLSearchParams(params);
  csv.set('tab', filters.tab);
  const add = html`<a class="button primary" href="/tasks/new">New task</a>`;
  return layout(
    'Tasks',
    html`${pageHeader('Tasks', undefined, [csvButton(`/tasks.csv${csvQuery(csv)}`), add])}
    ${tabLinks(filters)} ${savedViewBar(db, actor, 'tasks')}
    ${listCard(html`${body}${pager(slice, params)}`, filterForm(db, filters))}`,
  );
}

export function tasksCsvRows(
  db: DatabaseSync,
  actor: Actor,
  params: URLSearchParams,
  today: string,
): Array<Array<string | number | null>> {
  const tasks = listTasks(db, taskFilters(params), sightOf(db, actor), today);
  const header = [
    'Task',
    'Type',
    'Priority',
    'Status',
    'Due',
    'Owner',
    'Company',
    'Contact',
    'Deal',
    'Loan',
    'Notes',
  ];
  const body = tasks.map((task) => [
    task.title,
    typeLabel(task.type),
    task.priority,
    task.status,
    task.due_on,
    task.owner_name,
    task.company_name,
    task.contact_name,
    task.deal_name,
    task.loan_number,
    task.notes,
  ]);
  return [header, ...body];
}

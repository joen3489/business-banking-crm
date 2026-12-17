import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { mayManageTask, mayReassignTask, userSeesUnit } from '../../commands/tasks.ts';
import { AppError } from '../../errors.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { taskPath } from '../paths.ts';
import { card, pill, words } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';
import { taskParent } from './crumb-parents.ts';
import {
  addDetails,
  longDate,
  recordColumns,
  recordHeader,
  recordTitle,
  summaryList,
} from './record-layout.ts';
import { loadTask } from './task-data.ts';
import type { TaskListRow } from './task-data.ts';
import { detailFields } from './task-forms.ts';
import { dueCell, relatedLinks, typeLabel } from './task-widgets.ts';
import { contactActions, contactCard, taskContact } from './task-contact.ts';
import { originLine } from './task-origin.ts';
import { actionBar } from './record-bar.ts';
import { snoozeForm } from './today-sections.ts';
import { checkboxField, postForm, selectField, userOptions } from './widgets.ts';
import { configuredDateOf, configuredToday } from '../../dates.ts';

const STATUS_TONES: Record<string, Tone> = { open: 'info', done: 'good', cancelled: 'warn' };
const LOGGABLE_TYPES = ['call', 'email', 'follow_up'];

function summaryCard(db: DatabaseSync, sight: Sight, task: TaskListRow): SafeHtml {
  const closed = task.completed_at ? longDate(configuredDateOf(task.completed_at)) : '';
  const items = [
    { label: 'Type', value: typeLabel(task.type) },
    { label: 'Priority', value: words(task.priority) },
    { label: 'Due', value: longDate(task.due_on) },
    { label: 'Owner', value: task.owner_name },
    { label: 'Created by', value: task.creator_name ?? task.created_by },
    { label: task.status === 'done' ? 'Completed' : 'Closed', value: closed },
  ];
  const shown = task.completed_at ? items : items.slice(0, -1);
  return card(
    'Details',
    html`${summaryList(shown)}
      <p>${relatedLinks(task)}</p>
      ${originLine(db, sight, task.id)}
      <p class="activity-body">${task.notes}</p>`,
  );
}

function canLog(task: TaskListRow, actor: Actor): boolean {
  const linked =
    task.company_id || task.contact_id || task.deal_id || task.loan_id || task.referral_source_id;
  return actor.role !== 'analyst' && Boolean(linked) && LOGGABLE_TYPES.includes(task.type);
}

function completeCard(task: TaskListRow, actor: Actor): SafeHtml {
  const log = canLog(task, actor)
    ? [checkboxField('Log as a note on the linked records', 'logActivity', false)]
    : [];
  return html`${postForm(taskPath(task.id, '/complete'), 'Mark done', log, task.version)}
  ${postForm(taskPath(task.id, '/cancel'), 'Cancel task', [], task.version)}`;
}

function editSection(task: TaskListRow): SafeHtml {
  const action = taskPath(task.id, '/update');
  return addDetails({
    id: 'edit',
    summary: 'Edit',
    formAction: action,
    body: postForm(action, 'Save', detailFields({ ...task, dueOn: task.due_on }), task.version),
  });
}

/** Only people who can see the task's team are offered: a hand-over to anyone else is refused. */
function ownerChoices(db: DatabaseSync, task: TaskListRow) {
  return userOptions(db).filter(([id]) => userSeesUnit(db, id, task.unit_id));
}

function reassignSection(db: DatabaseSync, task: TaskListRow, actor: Actor): SafeHtml {
  const action = taskPath(task.id, '/reassign');
  if (task.owner_id === null && actor.role === 'banker') {
    const mine = html`<input type="hidden" name="ownerId" value="${actor.id}" />`;
    return postForm(action, 'Take this task', [mine], task.version);
  }
  return addDetails({
    id: 'reassign',
    summary: 'Reassign',
    formAction: action,
    body: postForm(
      action,
      'Reassign',
      [selectField('New owner', 'ownerId', ownerChoices(db, task), task.owner_id)],
      task.version,
    ),
  });
}

function actionsCard(db: DatabaseSync, task: TaskListRow, actor: Actor): SafeHtml | '' {
  if (!mayManageTask(actor, task)) {
    return '';
  }
  if (task.status !== 'open') {
    return card('Manage', postForm(taskPath(task.id, '/reopen'), 'Reopen', [], task.version));
  }
  const reassign = mayReassignTask(actor, task) ? reassignSection(db, task, actor) : '';
  return card('Manage', html`${completeCard(task, actor)} ${editSection(task)} ${reassign}`);
}

/** One task: its details, links, and the actions its owner, creator or a manager may take. */
export function taskPage(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const task = loadTask(db, sightOf(db, actor), id);
  if (!task) {
    throw new AppError(404, 'Task not found');
  }
  const manage = actionsCard(db, task, actor);
  const sight = sightOf(db, actor);
  const contact = taskContact(db, sight, task);
  const today = configuredToday();
  const overdue = task.status === 'open' && task.due_on && task.due_on < today;
  const badge = html`${pill(words(task.status), STATUS_TONES[task.status] ?? 'neutral')}
  ${overdue ? dueCell(task, today) : ''}`;
  const actions = [...contactActions(task, actor, contact), snoozeForm(task, actor)];
  const bar = task.status === 'open' ? actionBar('Task actions', actions) : '';
  const side = [contactCard(db, contact), manage].filter((item) => item !== '');
  return layout(
    recordTitle('Task', task.title),
    html`${recordHeader({
      collection: { label: 'Tasks', href: '/tasks' },
      parent: taskParent(task),
      title: task.title,
      badge,
      symbol: 'tasks',
    })}
    ${bar} ${recordColumns(summaryCard(db, sight, task), side)}`,
  );
}

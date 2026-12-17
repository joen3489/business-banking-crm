import { overdueText } from './when.ts';
import type { Actor } from '../../auth/actor.ts';
import { mayManageTask } from '../../commands/tasks.ts';
import { TASK_TYPES, labelOf } from '../../domain/vocab.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import {
  companyPath,
  contactPath,
  dealPath,
  loanPath,
  referralSourcePath,
  taskPath,
} from '../paths.ts';
import { pill } from './layout-widgets.ts';
import { daysUntil, longDate } from './record-layout.ts';
import { postForm } from './widgets.ts';
import { loadTask } from './task-data.ts';
import { sightOf } from '../../auth/sight.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { TaskListRow, TaskTarget } from './task-data.ts';

registerSavedNotice('taskdone', () => html`<p class="notice" role="status">Task marked done.</p>`);
registerSavedNotice('snoozed', () => html`<p class="notice" role="status">Task snoozed.</p>`);

/** "3 days overdue" (capped at "Over 90 days overdue"), "Today", or the due date; empty for an undated task. */
export function dueCell(task: TaskListRow, today: string): SafeHtml | string {
  if (!task.due_on) {
    return '';
  }
  const days = daysUntil(today, task.due_on);
  if (task.status === 'open' && days < 0) {
    return pill(overdueText(-days), 'bad');
  }
  return task.status === 'open' && days === 0 ? pill('Today', 'warn') : longDate(task.due_on);
}

export function priorityPill(priority: string): SafeHtml | string {
  return priority === 'normal' ? '' : pill(priority === 'high' ? 'High' : 'Low', 'neutral');
}

export const typeLabel = (type: string): string => labelOf(TASK_TYPES, type);

type Related = {
  target: TaskTarget;
  kind: string;
  id: string | null;
  name: string | null;
  path: (id: string) => string;
};

function relatedOf(task: TaskListRow): Related[] {
  const loan = task.loan_number ?? 'Loan';
  return [
    { target: 'dealId', kind: 'Deal', id: task.deal_id, name: task.deal_name, path: dealPath },
    { target: 'loanId', kind: 'Loan', id: task.loan_id, name: loan, path: loanPath },
    {
      target: 'companyId',
      kind: 'Company',
      id: task.company_id,
      name: task.company_name,
      path: companyPath,
    },
    {
      target: 'contactId',
      kind: 'Contact',
      id: task.contact_id,
      name: task.contact_name,
      path: contactPath,
    },
    {
      target: 'referralSourceId',
      kind: 'Referral source',
      id: task.referral_source_id,
      name: task.referral_source_name,
      path: referralSourcePath,
    },
  ];
}

/**
 * Links to the records a task is about, each named by kind ("Deal: …", "Company: …") and joined
 * with " · ". `omit` leaves out the record whose page the list is drawn on.
 */
export function relatedLinks(task: TaskListRow, omit?: TaskTarget): SafeHtml {
  const links = relatedOf(task)
    .filter((entry) => entry.id && entry.target !== omit)
    .map((entry) => html`<a href="${entry.path(entry.id!)}">${entry.kind}: ${entry.name}</a>`);
  const joined = links.map((link, index) => (index === 0 ? link : html` · ${link}`));
  return html`<span class="task-related">${joined}</span>`;
}

/** The one-click Done button, for tasks the viewer may complete. */
export function completeForm(task: TaskListRow, actor: Actor): SafeHtml | '' {
  if (task.status !== 'open' || !mayManageTask(actor, task)) {
    return '';
  }
  return html`<div class="task-done">
    ${postForm(taskPath(task.id, '/complete'), 'Done', [], task.version, { small: true })}
  </div>`;
}

/** How a record page draws its task table: without itself in Related to, and Priority only when used. */
export type TaskRowOptions = { omit?: TaskTarget; priority?: boolean; returnTo?: string };

/**
 * One table row: Done button, title and type, due, priority, owner and related records. On a phone
 * (`phone-rows`) it is two lines: title and due, then "Unassigned" when no one owns it, the related
 * records and Done.
 */
export function taskRow(
  task: TaskListRow,
  actor: Actor,
  today: string,
  options: TaskRowOptions = {},
): SafeHtml {
  const back = options.returnTo ? `?returnTo=${encodeURIComponent(options.returnTo)}` : '';
  const priority = options.priority === false ? '' : html`<td>${priorityPill(task.priority)}</td>`;
  return html`<tr>
    <td class="r-act">${completeForm(task, actor)}</td>
    <td class="r-title">
      <a class="record-identity" href="${taskPath(task.id)}${back}">${task.title}</a>
      <div class="sub">${typeLabel(task.type)}</div>
    </td>
    <td class="r-end">${dueCell(task, today)}</td>
    ${priority}
    <td class="${task.owner_id === null ? 'r-sub r-strong' : ''}">${task.owner_name}</td>
    <td class="r-sub">${relatedLinks(task, options.omit)}</td>
  </tr>`;
}

export const TASK_HEADERS = ['', 'Task', 'Due', 'Priority', 'Owner', 'Related to'];

/** The line a Done leaves on Today: shown for one page view, with the form that reopens the task. */
export function undoNotice(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  taskId: string | null,
): SafeHtml | '' {
  const task = taskId ? loadTask(db, sightOf(db, actor), taskId) : undefined;
  if (!task || task.status !== 'done' || !mayManageTask(actor, task)) {
    return '';
  }
  const undo = postForm(taskPath(task.id, '/reopen'), 'Undo', [], task.version, { small: true });
  return html`<div class="notice" role="status"><span>Done: ${task.title}</span> ${undo}</div>`;
}

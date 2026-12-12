import type { Actor } from '../../auth/actor.ts';
import { mayManageTask } from '../../commands/tasks.ts';
import { TASK_TYPES, labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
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
import type { TaskListRow } from './task-data.ts';

/** "3 days overdue", "Today", or the due date; empty for an undated task. */
export function dueCell(task: TaskListRow, today: string): SafeHtml | string {
  if (!task.due_on) {
    return '';
  }
  const days = daysUntil(today, task.due_on);
  if (task.status === 'open' && days < 0) {
    return pill(`${-days} ${days === -1 ? 'day' : 'days'} overdue`, 'bad');
  }
  return task.status === 'open' && days === 0 ? pill('Today', 'warn') : longDate(task.due_on);
}

export function priorityPill(priority: string): SafeHtml | string {
  return priority === 'normal' ? '' : pill(priority === 'high' ? 'High' : 'Low', 'neutral');
}

export const typeLabel = (type: string): string => labelOf(TASK_TYPES, type);

/** Links to the records a task is about: deal, loan, company, contact. */
export function relatedLinks(task: TaskListRow): SafeHtml {
  const links: SafeHtml[] = [];
  if (task.deal_id) {
    links.push(html`<a href="${dealPath(task.deal_id)}">${task.deal_name}</a>`);
  }
  if (task.loan_id) {
    links.push(html`<a href="${loanPath(task.loan_id)}">${task.loan_number ?? 'Loan'}</a>`);
  }
  if (task.company_id) {
    links.push(html`<a href="${companyPath(task.company_id)}">${task.company_name}</a>`);
  }
  if (task.contact_id) {
    links.push(html`<a href="${contactPath(task.contact_id)}">${task.contact_name}</a>`);
  }
  if (task.referral_source_id) {
    const path = referralSourcePath(task.referral_source_id);
    links.push(html`<a href="${path}">${task.referral_source_name}</a>`);
  }
  return html`<span class="task-related">${links.map((link) => html`${link} `)}</span>`;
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

/** One table row: Done button, title and type, due, priority, owner and related records. */
export function taskRow(task: TaskListRow, actor: Actor, today: string): SafeHtml {
  return html`<tr>
    <td>${completeForm(task, actor)}</td>
    <td>
      <a class="record-identity" href="${taskPath(task.id)}">${task.title}</a>
      <div class="sub">${typeLabel(task.type)}</div>
    </td>
    <td>${dueCell(task, today)}</td>
    <td>${priorityPill(task.priority)}</td>
    <td>${task.owner_name}</td>
    <td>${relatedLinks(task)}</td>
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

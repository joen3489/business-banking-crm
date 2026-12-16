import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { WRITERS } from '../../commands/shared.ts';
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
import { emailLink, phoneLink } from './contact-links.ts';
import { methodsOfContact } from './directory-data.ts';
import { card } from './layout-widgets.ts';
import { summaryList } from './record-layout.ts';
import type { TaskListRow } from './task-data.ts';

type TaskContact = { id: string; display_name: string; title: string | null };

/**
 * The person to call about a task: its own contact, else the primary contact of its deal. The task
 * query already blanks a deal the viewer cannot see; the deal is read again through `visibleSql` so
 * a hidden deal's person never shows. Archived and merged people are never offered.
 */
export function taskContact(
  db: DatabaseSync,
  sight: Sight,
  task: TaskListRow,
): TaskContact | undefined {
  const sql = `SELECT k.id, k.display_name, k.title FROM contacts k
    WHERE k.archived_at IS NULL AND k.merged_into_id IS NULL AND k.id = COALESCE(?,
      (SELECT d.primary_contact_id FROM deals d WHERE d.id = ? AND ${visibleSql(sight, 'deals', 'd')}))`;
  return db.prepare(sql).get(task.contact_id, task.deal_id) as TaskContact | undefined;
}

function firstMethod(db: DatabaseSync, contactId: string, kind: string): string | undefined {
  return methodsOfContact(db, contactId).find((method) => method.kind === kind)?.value;
}

/** Name, title, phone (`tel:`) and email (`mailto:`) of the person the task is about. */
export function contactCard(db: DatabaseSync, contact: TaskContact | undefined): SafeHtml | '' {
  if (!contact) {
    return '';
  }
  const items = [
    {
      label: 'Name',
      value: html`<a href="${contactPath(contact.id)}">${contact.display_name}</a>`,
    },
    { label: 'Title', value: contact.title ?? '' },
    { label: 'Phone', value: phoneLink(firstMethod(db, contact.id, 'phone')) },
    { label: 'Email', value: emailLink(firstMethod(db, contact.id, 'email')) },
  ];
  return card('Who to contact', summaryList(items.filter((item) => item.value !== '')));
}

/** The record whose log form a task opens: its deal, its contact, then its loan, company or source. */
function logTarget(task: TaskListRow): string | null {
  const order: Array<[string | null, (id: string) => string]> = [
    [task.deal_id, dealPath],
    [task.contact_id, contactPath],
    [task.loan_id, loanPath],
    [task.company_id, companyPath],
    [task.referral_source_id, referralSourcePath],
  ];
  const found = order.find(([id]) => id);
  return found ? found[1](found[0]!) : null;
}

/** The record an email goes from: the contact, else the deal, else the company. */
function emailTarget(task: TaskListRow, contact: TaskContact | undefined): string | null {
  if (contact) {
    return contactPath(contact.id, '/email');
  }
  if (task.deal_id) {
    return dealPath(task.deal_id, '/email');
  }
  return task.company_id ? companyPath(task.company_id, '/email') : null;
}

/**
 * "Log a call" opens the linked record's call form and "Email" its compose page, each with
 * `returnTo` the task, so saving or sending comes back here.
 */
export function contactActions(
  task: TaskListRow,
  actor: Actor,
  contact: TaskContact | undefined,
): SafeHtml[] {
  if (task.status !== 'open' || !(WRITERS as readonly string[]).includes(actor.role)) {
    return [];
  }
  const back = encodeURIComponent(taskPath(task.id));
  const log = logTarget(task);
  const email = emailTarget(task, contact);
  const actions: SafeHtml[] = [];
  if (log) {
    actions.push(
      html`<a class="button small primary" href="${log}?add=log-call&returnTo=${back}#log-call"
        >Log a call</a
      >`,
    );
  }
  if (email) {
    actions.push(html`<a class="button small" href="${email}?returnTo=${back}">Email</a>`);
  }
  return actions;
}

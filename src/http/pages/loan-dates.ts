import { overdueText } from './when.ts';
import type { KeyDate } from '../../domain/key-dates.ts';
import { TASK_TYPES } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { loanPath } from '../paths.ts';
import { renewalHref } from './key-dates.ts';
import { pill } from './layout-widgets.ts';
import { addDetails, daysUntil } from './record-layout.ts';
import { dateField, postForm, selectField, textField, vocabOptions } from './widgets.ts';
import { dateTag } from './when.ts';

export type LoanDateSource = {
  id: string;
  title: string;
  borrower_company_id: string | null;
  product?: string | null;
  current_balance_cents: number | null;
  closed_on: string | null;
};

type DateKind = 'maturity' | 'review';

const WORDING: Record<DateKind, string> = { maturity: 'matures', review: 'annual review' };

/** "In 12 days", "Today" or "3 days overdue", as a pill that turns red once the date has passed. */
export function daysPill(on: string, today: string): SafeHtml {
  const days = daysUntil(today, on);
  if (days < 0) {
    return pill(overdueText(-days), 'bad');
  }
  const text = days === 0 ? 'Today' : `In ${days} ${days === 1 ? 'day' : 'days'}`;
  return pill(text, days <= 30 ? 'warn' : 'neutral');
}

/** Where the Create task form returns: the loan's task list, with the "Task added." notice. */
export function loanTaskReturn(loanId: string): string {
  return `${loanPath(loanId)}?saved=task#sec-tasks`;
}

/** The task a date suggests: "Loan DL-1002 matures", due on the date or today when it has passed. */
export function taskDefaults(
  loan: LoanDateSource,
  kind: DateKind,
  on: string,
  today: string,
): { title: string; dueOn: string } {
  return { title: `${loan.title} ${WORDING[kind]}`, dueOn: on < today ? today : on };
}

/** The new-deal address for a renewal: the borrower, product, balance and the maturity as close date. */
export function loanRenewalHref(loan: LoanDateSource, on: string): string {
  const date: KeyDate = {
    kind: 'maturity',
    on,
    title: loan.title,
    detail: '',
    href: loanPath(loan.id),
    ownerId: null,
    ownerName: null,
    loanId: loan.id,
    companyId: loan.borrower_company_id,
    contactId: null,
    product: loan.product ?? null,
    balanceCents: loan.current_balance_cents,
  };
  return renewalHref(date);
}

/** A folded task form, filled in for this date and linked to the loan; saving returns to the loan. */
function createTaskFold(loan: LoanDateSource, kind: DateKind, on: string, today: string) {
  const defaults = taskDefaults(loan, kind, on, today);
  const hidden = html`<input type="hidden" name="loanId" value="${loan.id}" />
    <input type="hidden" name="returnTo" value="${loanTaskReturn(loan.id)}" />`;
  return addDetails({
    id: `task-${kind}`,
    summary: 'Create task',
    formAction: '/tasks',
    body: postForm('/tasks', 'Create task', [
      hidden,
      textField('Title', 'title', defaults.title, { required: true, max: 200 }),
      dateField('Due', 'dueOn', defaults.dueOn),
      selectField('Type', 'type', vocabOptions(TASK_TYPES), 'follow_up'),
    ]),
  });
}

/**
 * A maturity or review date with its "In N days" pill; on an open loan a writer also gets Create
 * task and, for a maturity with a borrower and no renewal yet, Start renewal deal.
 */
export function loanDateValue(
  loan: LoanDateSource,
  kind: DateKind,
  on: string | null | undefined,
  options: { today: string; writable: boolean; renewal?: unknown },
): SafeHtml | string {
  if (!on) {
    return '';
  }
  if (loan.closed_on !== null) {
    return dateTag(on);
  }
  const renewal =
    kind === 'maturity' && loan.borrower_company_id !== null && !options.renewal
      ? html`<a class="button small" href="${loanRenewalHref(loan, on)}">Start renewal deal</a>`
      : '';
  const actions = options.writable
    ? html`<div class="loan-date-actions">
        ${createTaskFold(loan, kind, on, options.today)} ${renewal}
      </div>`
    : '';
  return html`${dateTag(on)} ${daysPill(on, options.today)} ${actions}`;
}

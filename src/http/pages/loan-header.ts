import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { companyPath, loanPath } from '../paths.ts';
import { pageHeader } from './layout-widgets.ts';
import { actionBar, openFormLink } from './record-bar.ts';
import { breadcrumb } from './record-layout.ts';

type HeaderLoan = {
  id: string;
  title: string;
  borrower_company_id: string | null;
  legal_name: string | null;
};

/**
 * "Companies / <borrower> / Loan DL-1002" when the borrower is linked, so the company is one click
 * away; "Loans / <loan>" while it is not.
 */
function loanCrumb(loan: HeaderLoan): SafeHtml {
  if (loan.borrower_company_id === null || loan.legal_name === null) {
    return breadcrumb('Loans', '/loans', loan.title);
  }
  return html`<div class="loan-crumb">
    <a href="/companies">Companies</a> /
    ${breadcrumb(loan.legal_name, companyPath(loan.borrower_company_id), loan.title)}
  </div>`;
}

export function loanHeader(loan: HeaderLoan, subtitle: SafeHtml, badge: SafeHtml): SafeHtml {
  const symbol = html`<span class="record-symbol">${icon('bank')}</span>`;
  return html`<header class="record-header">
    ${loanCrumb(loan)} ${pageHeader(loan.title, subtitle, undefined, badge, symbol)}
  </header>`;
}

/** Log a call, Add task, Email borrower and Prep: the loan's everyday actions. */
export function loanBar(loan: HeaderLoan, writer: boolean, email: string | null): SafeHtml {
  const base = loanPath(loan.id);
  const mail = email
    ? html`<a class="button small" href="${`mailto:${email}`}">Email borrower</a>`
    : '';
  const prep = loan.borrower_company_id
    ? html`<a
        class="button small"
        href="${companyPath(loan.borrower_company_id, '/prep')}"
        aria-label="Meeting prep"
        >Prep</a
      >`
    : '';
  return actionBar('Loan actions', [
    writer ? openFormLink(base, 'log-call', 'Log a call') : '',
    writer ? openFormLink(base, 'add-task', 'Add task') : '',
    mail,
    prep,
  ]);
}

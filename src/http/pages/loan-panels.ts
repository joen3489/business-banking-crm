import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, loanPath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import { differencesOfLoans, differsMarker } from './loan-tableau.ts';
import type { LoanDifference } from '../../tableau/loan-diff.ts';
import { outstanding, statusPill, unlinkedPill } from './loan-list.ts';
import type { LoanListRow } from './loan-list.ts';
import { emptyRow } from './record-layout.ts';
import { companyLoanDates, loanDatesTable } from './company-key-dates.ts';
import { configuredToday } from '../../dates.ts';
import { table } from './widgets.ts';
import { dateTag } from './when.ts';

const WRITE_ROLES = ['admin', 'manager', 'banker'];

function loansWhere(db: DatabaseSync, actor: Actor, where: string, id: string): LoanListRow[] {
  return db
    .prepare(
      `SELECT l.id, l.loan_number, l.borrower_company_id, c.legal_name, l.product,
              l.original_amount_cents, l.current_balance_cents, l.balance_as_of, l.rate_bps,
              l.maturity_on, l.status, NULL AS officer_name
       FROM loans l LEFT JOIN companies c ON c.id = l.borrower_company_id
       WHERE ${where} AND ${visibleSql(sightOf(db, actor), 'loans', 'l')}
       ORDER BY l.closed_on IS NOT NULL, l.maturity_on IS NULL, l.maturity_on, l.id`,
    )
    .all(id) as LoanListRow[];
}

function borrowerLink(loan: LoanListRow): SafeHtml {
  return loan.borrower_company_id === null
    ? unlinkedPill()
    : html`<a href="${companyPath(loan.borrower_company_id)}">${loan.legal_name}</a>`;
}

function panelRow(
  loan: LoanListRow,
  showBorrower: boolean,
  differences: Map<string, LoanDifference>,
): SafeHtml {
  const borrower = showBorrower ? html`<td class="r-sub">${borrowerLink(loan)}</td>` : '';
  const difference = differences.get(loan.id);
  return html`<tr>
    <td class="r-title">
      <a href="${loanPath(loan.id)}">${loan.loan_number ?? 'No number'}</a
      >${difference ? differsMarker(difference) : ''}
    </td>
    ${borrower}
    <td class="r-sub">${labelOf(PRODUCTS, loan.product)}</td>
    <td class="r-end">${formatCents(outstanding(loan))}</td>
    <td class="r-sub r-strong">${dateTag(loan.maturity_on)}</td>
    <td class="r-act">${statusPill(loan.status)}</td>
  </tr>`;
}

function loansTable(
  db: DatabaseSync,
  actor: Actor,
  loans: LoanListRow[],
  showBorrower: boolean,
  empty: string,
): SafeHtml {
  const differences = differencesOfLoans(
    db,
    actor,
    loans.map((loan) => loan.id),
  );
  const headers = [
    'Loan',
    ...(showBorrower ? ['Borrower'] : []),
    'Product',
    'Balance',
    'Matures',
    'Status',
  ];
  const rows = loans.map((loan) => panelRow(loan, showBorrower, differences));
  const open = loans.filter((loan) => loan.status === 'pending' || loan.status === 'booked');
  const total = open.reduce((sum, loan) => sum + outstanding(loan), 0);
  const footer = open.length
    ? html`<p class="loans-note">Open loans: ${formatCents(total)} outstanding</p>`
    : '';
  const numeric = [showBorrower ? 4 : 3];
  return html`${table(headers, rows, empty, numeric, [], { className: 'phone-rows' })}${footer}`;
}

/** The company's loans as borrower, with the open total and the open loans' key dates. */
export function companyLoansPanel(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const loans = loansWhere(db, actor, 'l.borrower_company_id = ?', companyId);
  const add = WRITE_ROLES.includes(actor.role)
    ? html`<p><a href="/loans/new?companyId=${encodeURIComponent(companyId)}">Add a loan</a></p>`
    : '';
  if (loans.length === 0) {
    return emptyRow('No loans', add);
  }
  const dates = companyLoanDates(db, sightOf(db, actor), companyId);
  const keyDates = loanDatesTable(dates, configuredToday());
  return card('Loans', html`${loansTable(db, actor, loans, false, 'No loans.')}${keyDates}${add}`);
}

/** Loans booked from the deal, and a link to book one while the deal is won. */
export function dealLoansPanel(db: DatabaseSync, actor: Actor, dealId: string): SafeHtml | '' {
  const loans = loansWhere(db, actor, 'l.deal_id = ?', dealId);
  const deal = db
    .prepare(
      `SELECT d.status FROM deals d
       WHERE d.id = ? AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}`,
    )
    .get(dealId) as { status: string } | undefined;
  const canBook = deal?.status === 'won' && WRITE_ROLES.includes(actor.role);
  if (loans.length === 0 && !canBook) {
    return '';
  }
  const book = canBook
    ? html`<p><a href="/loans/new?dealId=${encodeURIComponent(dealId)}">Book a loan</a></p>`
    : '';
  return card('Loans', html`${loansTable(db, actor, loans, false, 'No loans booked yet.')}${book}`);
}

/** Loans the contact guarantees. */
export function contactLoansPanel(
  db: DatabaseSync,
  actor: Actor,
  contactId: string,
): SafeHtml | '' {
  const loans = loansWhere(
    db,
    actor,
    'l.id IN (SELECT loan_id FROM loan_guarantors WHERE contact_id = ?)',
    contactId,
  );
  return loans.length ? card('Guaranteed loans', loansTable(db, actor, loans, true, '')) : '';
}

/** Loans booked from won deals a referral source sent: what "Loans booked" on its page counts. */
export function referralSourceLoansPanel(
  db: DatabaseSync,
  actor: Actor,
  sourceId: string,
): SafeHtml | '' {
  const deals = visibleSql(sightOf(db, actor), 'deals', 'd');
  const loans = loansWhere(
    db,
    actor,
    `l.status <> 'pending' AND l.deal_id IN (SELECT d.id FROM deals d
       WHERE d.referral_source_id = ? AND d.status = 'won' AND ${deals})`,
    sourceId,
  );
  return loans.length ? card('Loans booked', loansTable(db, actor, loans, true, '')) : '';
}

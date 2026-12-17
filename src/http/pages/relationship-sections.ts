import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { COMPANY_ROLES, PRODUCTS, TICKLER_KINDS, labelOf } from '../../domain/vocab.ts';
import { formatRate } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, loanPath } from '../paths.ts';
import { peopleAtCompany } from './directory-data.ts';
import { card } from './layout-widgets.ts';
import { emptyRow, loanMoney, longDate } from './record-layout.ts';
import { relatedCompanies } from './related-data.ts';
import { figuresLine, kindCell } from './related-panel.ts';
import { table } from './widgets.ts';

/**
 * Sections the annual relationship review and the relationship summary share. Every one reads
 * through the viewer's sight: a walled team's loans and ticklers never appear, and related
 * companies' balances leave out what the viewer cannot see.
 */

export type ReviewLoan = {
  id: string;
  loan_number: string | null;
  product: string;
  current_balance_cents: number | null;
  original_amount_cents: number | null;
  maturity_on: string | null;
  next_review_on: string | null;
  ticklers: { kind: string; next_due_on: string }[];
};

/** The company's open loans the viewer sees, each with its outstanding ticklers, soonest maturity first. */
export function loansOf(db: DatabaseSync, sight: Sight, companyId: string): ReviewLoan[] {
  const loans = db
    .prepare(
      `SELECT l.id, l.loan_number, l.product, l.current_balance_cents, l.original_amount_cents,
              l.maturity_on, l.next_review_on
       FROM loans l
       WHERE l.borrower_company_id = ? AND l.closed_on IS NULL AND ${visibleSql(sight, 'loans', 'l')}
       ORDER BY l.maturity_on IS NULL, l.maturity_on, l.id`,
    )
    .all(companyId) as Omit<ReviewLoan, 'ticklers'>[];
  const ticklers = db
    .prepare(
      `SELECT t.loan_id, t.kind, t.next_due_on FROM loan_ticklers t
       JOIN loans l ON l.id = t.loan_id
       WHERE l.borrower_company_id = ? AND l.closed_on IS NULL AND t.next_due_on IS NOT NULL
         AND ${visibleSql(sight, 'loan_ticklers', 't')} AND ${visibleSql(sight, 'loans', 'l')}
       ORDER BY t.next_due_on, t.id`,
    )
    .all(companyId) as { loan_id: string; kind: string; next_due_on: string }[];
  return loans.map((loan) => ({
    ...loan,
    ticklers: ticklers.filter((tickler) => tickler.loan_id === loan.id),
  }));
}

function ticklerLines(loan: ReviewLoan, today: string): SafeHtml | '' {
  if (loan.ticklers.length === 0) {
    return '';
  }
  const items = loan.ticklers.map(
    (tickler) =>
      html`<li>
        ${labelOf(TICKLER_KINDS, tickler.kind)}, due
        ${longDate(tickler.next_due_on)}${
          tickler.next_due_on < today ? html` <strong>(overdue)</strong>` : ''
        }
      </li>`,
  );
  return html`<ul class="review-ticklers">
    ${items}
  </ul>`;
}

function loanRow(loan: ReviewLoan, today: string): SafeHtml {
  const balance = loan.current_balance_cents ?? loan.original_amount_cents;
  return html`<tr>
    <td>
      <a href="${loanPath(loan.id)}">${loan.loan_number ?? 'No number'}</a>
      ${ticklerLines(loan, today)}
    </td>
    <td>${labelOf(PRODUCTS, loan.product)}</td>
    <td>${loanMoney(balance)}</td>
    <td>${loan.maturity_on ? longDate(loan.maturity_on) : ''}</td>
    <td>${loan.next_review_on ? longDate(loan.next_review_on) : ''}</td>
  </tr>`;
}

/** "Loans, maturities and ticklers": each open loan with the documents still to collect under it. */
export function loansSection(loans: ReviewLoan[], today: string): SafeHtml {
  if (loans.length === 0) {
    return emptyRow('Loans: none open.');
  }
  const headers = ['Loan and ticklers due', 'Product', 'Balance', 'Maturity', 'Annual review'];
  return card(
    'Loans, maturities and ticklers',
    table(
      headers,
      loans.map((loan) => loanRow(loan, today)),
      'No open loans.',
      [3],
    ),
  );
}

/** "Contacts and roles": the current people with their role, ownership and start date. */
export function rolesSection(db: DatabaseSync, companyId: string): SafeHtml {
  const people = peopleAtCompany(db, companyId).filter((person) => !person.ended_on);
  const rows = people.map(
    (person) =>
      html`<tr>
        <td><a href="${contactPath(person.contact_id)}">${person.display_name}</a></td>
        <td>${labelOf(COMPANY_ROLES, person.role)}</td>
        <td>${person.ownership_bps === null ? '' : formatRate(person.ownership_bps)}</td>
        <td>${person.started_on ? longDate(person.started_on) : ''}</td>
      </tr>`,
  );
  return card(
    'Contacts and roles',
    table(['Name', 'Role', 'Ownership', 'Since'], rows, 'No people recorded yet.', [3]),
  );
}

/** "Related companies": the household, each with how it is related and what the viewer sees of its book. */
export function relatedSection(db: DatabaseSync, sight: Sight, companyId: string): SafeHtml {
  const related = relatedCompanies(db, sight, companyId).filter((row) => !row.archived);
  if (related.length === 0) {
    return emptyRow('Related companies: none recorded.');
  }
  const rows = related.map(
    (row) =>
      html`<tr>
        <td><a href="${companyPath(row.companyId)}">${row.name}</a></td>
        <td>${kindCell(row)}</td>
        <td>${figuresLine(row.figures)}</td>
      </tr>`,
  );
  return card(
    'Related companies',
    table(['Company', 'Relationship', 'With us'], rows, 'No related companies.'),
  );
}

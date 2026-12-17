import { overdueText } from './when.ts';
import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { nextAnniversary } from '../../domain/key-dates.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, loanPath } from '../paths.ts';
import { pill } from './layout-widgets.ts';
import { daysUntil } from './record-layout.ts';
import { table } from './widgets.ts';
import { dateTag } from './when.ts';

/** One dated event on a company: a loan's maturity or annual review, or its membership anniversary. */
export type CompanyKeyDate = { on: string; what: string; href: string };

type LoanDateRow = {
  id: string;
  loan_number: string | null;
  maturity_on: string | null;
  next_review_on: string | null;
};

/** Maturities and annual reviews of the company's open loans the viewer can see, earliest first. */
export function companyLoanDates(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
): CompanyKeyDate[] {
  const rows = db
    .prepare(
      `SELECT l.id, l.loan_number, l.maturity_on, l.next_review_on FROM loans l
       WHERE l.borrower_company_id = ? AND l.closed_on IS NULL AND ${visibleSql(sight, 'loans', 'l')}`,
    )
    .all(companyId) as LoanDateRow[];
  const dates = rows.flatMap((row) => {
    const loan = row.loan_number ? `Loan ${row.loan_number}` : 'Loan';
    const href = loanPath(row.id);
    return [
      ...(row.maturity_on ? [{ on: row.maturity_on, what: `${loan} matures`, href }] : []),
      ...(row.next_review_on
        ? [{ on: row.next_review_on, what: `${loan} annual review`, href }]
        : []),
    ];
  });
  return dates.sort((left, right) => left.on.localeCompare(right.on));
}

/** The open membership's next anniversary; memberships are shared directory data. */
function anniversaryDate(db: DatabaseSync, companyId: string, today: string): CompanyKeyDate[] {
  const row = db
    .prepare(
      `SELECT id, member_number, opened_on FROM memberships
       WHERE company_id = ? AND closed_on IS NULL AND archived_at IS NULL`,
    )
    .get(companyId) as { id: string; member_number: string; opened_on: string } | undefined;
  const on = row ? nextAnniversary(row.opened_on, today) : null;
  if (!row || on === null) {
    return [];
  }
  const what = `Member ${row.member_number} anniversary`;
  return [{ on, what, href: `/members/${encodeURIComponent(row.id)}` }];
}

/** The company's next relationship review, which is directory data like the company. */
function reviewDate(db: DatabaseSync, companyId: string): CompanyKeyDate[] {
  const row = db.prepare('SELECT next_review_on FROM companies WHERE id = ?').get(companyId) as
    { next_review_on: string | null } | undefined;
  return row?.next_review_on
    ? [
        {
          on: row.next_review_on,
          what: 'Relationship review',
          href: companyPath(companyId, '#review'),
        },
      ]
    : [];
}

/** The first key date on or after today, from loans the viewer can see, the review and the membership. */
export function nextCompanyKeyDate(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
  today: string,
): CompanyKeyDate | null {
  const upcoming = [
    ...companyLoanDates(db, sight, companyId),
    ...reviewDate(db, companyId),
    ...anniversaryDate(db, companyId, today),
  ].filter((date) => date.on >= today);
  upcoming.sort((left, right) => left.on.localeCompare(right.on));
  return upcoming[0] ?? null;
}

/** "In 12 days", "Today" or "3 days overdue". */
export function whenFromToday(on: string, today: string): string {
  const days = daysUntil(today, on);
  if (days === 0) {
    return 'Today';
  }
  const unit = Math.abs(days) === 1 ? 'day' : 'days';
  return days > 0 ? `In ${days} ${unit}` : overdueText(-days);
}

/** The Key dates rows under the company's loans: each date links to its loan. */
export function loanDatesTable(dates: CompanyKeyDate[], today: string): SafeHtml | '' {
  if (dates.length === 0) {
    return '';
  }
  const rows = dates.map(
    (date) =>
      html`<tr>
        <td class="r-sub r-strong">${dateTag(date.on)}</td>
        <td class="r-title"><a href="${date.href}">${date.what}</a></td>
        <td class="r-end">
          ${pill(whenFromToday(date.on, today), date.on < today ? 'bad' : 'neutral')}
        </td>
      </tr>`,
  );
  return html`<h3>Key dates</h3>
    ${table(['Date', 'Key date', 'When'], rows, '', [], [], { className: 'phone-rows' })}`;
}

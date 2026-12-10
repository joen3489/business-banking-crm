import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { KEY_DATE_WINDOWS, addDays } from '../domain/key-dates.ts';
import { loanPath } from '../http/paths.ts';
import { daysUntil, longDate } from '../http/pages/record-layout.ts';
import { teamClause } from './team.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type LoanDates = {
  id: string;
  loan_number: string | null;
  borrower: string;
  maturity_on: string | null;
  next_review_on: string | null;
  balance_cents: number;
  officer_id: string | null;
  officer: string | null;
  branch: string | null;
};

const LAST_WINDOW = KEY_DATE_WINDOWS[KEY_DATE_WINDOWS.length - 1] ?? 180;
const BUCKET_HEADERS = ['Past due', '30 days', '31 to 60', '61 to 90', '91 to 180'];

/** Booked loans with a maturity or review due within the last window (or already past due). */
function loanDates(context: ReportContext): LoanDates[] {
  const { db, actor, filters, today } = context;
  const end = addDays(today, LAST_WINDOW);
  const where = ["l.status = 'booked'", 'l.closed_on IS NULL'];
  const params: string[] = [];
  where.push(visibleSql(sightOf(db, actor), 'loans', 'l'));
  const team = teamClause(db, filters.teamId, 'l');
  if (team) {
    where.push(team);
  }
  if (filters.owner === 'unassigned') {
    where.push('l.officer_id IS NULL');
  } else if (filters.ownerId) {
    where.push('l.officer_id = ?');
    params.push(filters.ownerId);
  }
  if (filters.branchId) {
    where.push('coalesce(c.branch_id, u.branch_id) = ?');
    params.push(filters.branchId);
  }
  return db
    .prepare(
      `SELECT l.id, l.loan_number, coalesce(c.legal_name, 'Borrower not linked') AS borrower, l.maturity_on, l.next_review_on,
              coalesce(l.current_balance_cents, 0) AS balance_cents, l.officer_id,
              u.display_name AS officer, b.name AS branch
       FROM loans l
       LEFT JOIN companies c ON c.id = l.borrower_company_id
       LEFT JOIN users u ON u.id = l.officer_id
       LEFT JOIN branches b ON b.id = coalesce(c.branch_id, u.branch_id)
       WHERE ${where.join(' AND ')}
         AND (l.maturity_on <= ? OR l.next_review_on <= ?)
       ORDER BY coalesce(c.legal_name, '') COLLATE NOCASE, l.id`,
    )
    .all(...params, end, end) as LoanDates[];
}

/** 0 for past due, then 1 to 4 for the 30, 60, 90 and 180 day windows; null beyond them. */
export function bucketOf(today: string, on: string | null): number | null {
  if (on === null) {
    return null;
  }
  const days = daysUntil(today, on);
  if (days < 0) {
    return 0;
  }
  const index = KEY_DATE_WINDOWS.findIndex((window) => days <= window);
  return index === -1 ? null : index + 1;
}

function countsBy(
  loans: LoanDates[],
  today: string,
  field: 'maturity_on' | 'next_review_on',
): Cell[][] {
  const groups = new Map<string, { label: Cell[]; counts: number[] }>();
  for (const loan of loans) {
    const bucket = bucketOf(today, loan[field]);
    if (bucket === null) {
      continue;
    }
    const key = `${loan.officer_id ?? ''}|${loan.branch ?? ''}`;
    const group = groups.get(key) ?? {
      label: [loan.officer ?? 'Unassigned', loan.branch ?? ''],
      counts: [0, 0, 0, 0, 0],
    };
    group.counts[bucket] = (group.counts[bucket] ?? 0) + 1;
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((left, right) => String(left.label[0]).localeCompare(String(right.label[0])))
    .map((group) => [...group.label, ...group.counts]);
}

function detailRows(loans: LoanDates[], today: string): Cell[][] {
  const rows: Array<{ on: string; cells: Cell[] }> = [];
  for (const loan of loans) {
    for (const [kind, field] of [
      ['Maturity', 'maturity_on'],
      ['Annual review', 'next_review_on'],
    ] as const) {
      const on = loan[field];
      if (on !== null && bucketOf(today, on) !== null) {
        rows.push({
          on,
          cells: [
            longDate(on),
            kind,
            { text: loan.borrower, href: loanPath(loan.id) },
            loan.loan_number ?? '',
            loan.officer ?? 'Unassigned',
            loan.branch ?? '',
            { cents: loan.balance_cents },
          ],
        });
      }
    }
  }
  return rows.sort((left, right) => left.on.localeCompare(right.on)).map((row) => row.cells);
}

function bucketSection(slug: string, title: string, rows: Cell[][]): Section {
  return {
    slug,
    title,
    headers: ['Officer', 'Branch', ...BUCKET_HEADERS],
    rows,
    numeric: [3, 4, 5, 6, 7],
    empty: 'Nothing falls due in the next 180 days.',
  };
}

/** Booked loans maturing, and annual reviews due, in the next 30, 60, 90 and 180 days. */
export function maturitySections(context: ReportContext): Section[] {
  const loans = loanDates(context);
  const { today } = context;
  return [
    bucketSection('maturities', 'Loan maturities', countsBy(loans, today, 'maturity_on')),
    bucketSection('reviews', 'Annual reviews due', countsBy(loans, today, 'next_review_on')),
    {
      slug: 'loans',
      title: 'Loans behind the counts',
      headers: ['Date', 'Kind', 'Borrower', 'Loan', 'Officer', 'Branch', 'Balance'],
      rows: detailRows(loans, today),
      numeric: [7],
      empty: 'Nothing falls due in the next 180 days.',
    },
  ];
}

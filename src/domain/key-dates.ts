import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { companyPath, contactPath, loanPath } from '../http/paths.ts';
import { TICKLER_KINDS, labelOf } from './vocab.ts';

export type KeyDateKind = 'maturity' | 'review' | 'tickler' | 'company_review' | 'anniversary';

export type KeyDate = {
  kind: KeyDateKind;
  on: string;
  title: string;
  detail: string;
  href: string;
  /** The loan officer, or the owner of the member; empty when unassigned. */
  ownerId: string | null;
  ownerName: string | null;
  /** The records a task or a renewal deal about this date links to. */
  loanId: string | null;
  companyId: string | null;
  contactId: string | null;
  /** The loan's product and balance, which a renewal deal starts from. */
  product: string | null;
  balanceCents: number | null;
};

/** An ISO date some days later (or earlier, when negative). */
export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);
}

export const KEY_DATE_WINDOWS = [30, 60, 90, 180] as const;

export type KeyDateFilter = {
  /** Whose work counts: loan dates of hidden loans are left out; anniversaries stay for everyone. */
  sight: Sight;
  today: string;
  days: number;
  /** Empty for every kind. */
  kind?: KeyDateKind | '';
  /** Only dates this user is responsible for. */
  mineId?: string;
  /** Leave out dates before today. */
  upcomingOnly?: boolean;
};

/** A membership anniversary in `year`: a Feb 29 opening falls on Feb 28 in non-leap years. */
export function anniversaryIn(openedOn: string, year: number): string {
  const [, month = '01', day = '01'] = openedOn.split('-');
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const shown = month === '02' && day === '29' && !leap ? '28' : day;
  return `${String(year).padStart(4, '0')}-${month}-${shown}`;
}

/** The first anniversary on or after `from`, or null while the membership is younger than a year. */
export function nextAnniversary(openedOn: string, from: string): string | null {
  const openedYear = Number(openedOn.slice(0, 4));
  const fromYear = Number(from.slice(0, 4));
  for (const year of [fromYear, fromYear + 1]) {
    const candidate = anniversaryIn(openedOn, year);
    if (year > openedYear && candidate >= from) {
      return candidate;
    }
  }
  return null;
}

type LoanDateRow = {
  id: string;
  loan_number: string | null;
  legal_name: string | null;
  on: string;
  officer_id: string | null;
  officer_name: string | null;
  borrower_company_id: string | null;
  product: string;
  current_balance_cents: number | null;
  tickler_kind: string | null;
};

const LOAN_DATE_COLUMNS = {
  maturity: { column: 'maturity_on', detail: 'matures', from: '' },
  review: { column: 'next_review_on', detail: 'annual review', from: '' },
  tickler: {
    column: 'next_due_on',
    detail: 'tickler',
    from: 'JOIN loan_ticklers t ON t.loan_id = l.id AND t.next_due_on IS NOT NULL',
  },
} as const;

/** "Loan DL-1 matures", or for a tickler "Loan DL-1: Rent roll". */
function loanDetail(kind: keyof typeof LOAN_DATE_COLUMNS, row: LoanDateRow): string {
  const loan = row.loan_number ? `Loan ${row.loan_number}` : 'Loan';
  return kind === 'tickler'
    ? `${loan}: ${labelOf(TICKLER_KINDS, row.tickler_kind)}`
    : `${loan} ${LOAN_DATE_COLUMNS[kind].detail}`;
}

/** One kind of loan date inside the window; a tickler's date is on its own row. */
function loanDates(
  db: DatabaseSync,
  kind: keyof typeof LOAN_DATE_COLUMNS,
  filter: KeyDateFilter,
  end: string,
): KeyDate[] {
  const { from } = LOAN_DATE_COLUMNS[kind];
  const column = kind === 'tickler' ? 't.next_due_on' : `l.${LOAN_DATE_COLUMNS[kind].column}`;
  const where = [`l.closed_on IS NULL`, `${column} <= ?`, visibleSql(filter.sight, 'loans', 'l')];
  const params: string[] = [end];
  if (filter.upcomingOnly) {
    where.push(`${column} >= ?`);
    params.push(filter.today);
  }
  if (filter.mineId) {
    where.push('l.officer_id = ?');
    params.push(filter.mineId);
  }
  const rows = db
    .prepare(
      `SELECT l.id, l.loan_number, c.legal_name, ${column} AS "on", l.officer_id,
              u.display_name AS officer_name, l.borrower_company_id, l.product,
              l.current_balance_cents, ${kind === 'tickler' ? 't.kind' : 'NULL'} AS tickler_kind
       FROM loans l ${from}
       LEFT JOIN companies c ON c.id = l.borrower_company_id
       LEFT JOIN users u ON u.id = l.officer_id
       WHERE ${where.join(' AND ')}`,
    )
    .all(...params) as LoanDateRow[];
  return rows.map((row) => ({
    kind,
    on: row.on,
    title: row.legal_name ?? 'Borrower not linked',
    detail: loanDetail(kind, row),
    href: kind === 'tickler' ? `${loanPath(row.id)}#sec-ticklers` : loanPath(row.id),
    ownerId: row.officer_id,
    ownerName: row.officer_name,
    loanId: row.id,
    companyId: row.borrower_company_id,
    contactId: null,
    product: row.product,
    balanceCents: row.current_balance_cents,
  }));
}

type MembershipRow = {
  member_number: string;
  opened_on: string;
  company_id: string | null;
  contact_id: string | null;
  name: string;
  owner_id: string | null;
  owner_name: string | null;
};

function membershipRows(db: DatabaseSync, ownerId?: string): MembershipRow[] {
  return db
    .prepare(
      `SELECT m.member_number, m.opened_on, m.company_id, m.contact_id,
              COALESCE(c.legal_name, p.display_name) AS name,
              COALESCE(c.owner_id, p.owner_id) AS owner_id, u.display_name AS owner_name
       FROM memberships m
       LEFT JOIN companies c ON c.id = m.company_id AND c.archived_at IS NULL
       LEFT JOIN contacts p ON p.id = m.contact_id AND p.archived_at IS NULL
       LEFT JOIN users u ON u.id = COALESCE(c.owner_id, p.owner_id)
       WHERE m.closed_on IS NULL AND m.archived_at IS NULL AND COALESCE(c.legal_name, p.display_name) IS NOT NULL
         ${ownerId ? 'AND COALESCE(c.owner_id, p.owner_id) = ?' : ''}`,
    )
    .all(...(ownerId ? [ownerId] : [])) as MembershipRow[];
}

function anniversaryDates(
  db: DatabaseSync,
  today: string,
  end: string,
  ownerId?: string,
): KeyDate[] {
  const dates: KeyDate[] = [];
  for (const row of membershipRows(db, ownerId)) {
    const on = nextAnniversary(row.opened_on, today);
    if (on === null || on > end) {
      continue;
    }
    const years = Number(on.slice(0, 4)) - Number(row.opened_on.slice(0, 4));
    dates.push({
      kind: 'anniversary',
      on,
      title: row.name,
      detail: `Member ${row.member_number}, ${years} ${years === 1 ? 'year' : 'years'}`,
      href: row.company_id ? companyPath(row.company_id) : contactPath(row.contact_id ?? ''),
      ownerId: row.owner_id,
      ownerName: row.owner_name,
      loanId: null,
      companyId: row.company_id,
      contactId: row.contact_id,
      product: null,
      balanceCents: null,
    });
  }
  return dates;
}

/**
 * Companies whose relationship manager the viewer sees (or with none), so a manager's team view
 * lists only their line. The date itself is directory data on a shared company.
 */
function reviewOwnerSql(sight: Sight): string {
  if (sight.all) {
    return '1 = 1';
  }
  const units = sight.unitIds.map(() => '?').join(', ') || 'NULL';
  return `(c.owner_id IS NULL OR c.owner_id IN (SELECT id FROM users WHERE unit_id IN (${units})))`;
}

/** Each company's next relationship review inside the window. */
function companyReviewDates(db: DatabaseSync, filter: KeyDateFilter, end: string): KeyDate[] {
  const where = [
    'c.next_review_on IS NOT NULL',
    'c.next_review_on <= ?',
    'c.archived_at IS NULL',
    'c.merged_into_id IS NULL',
    reviewOwnerSql(filter.sight),
  ];
  const params: string[] = [end, ...(filter.sight.all ? [] : filter.sight.unitIds)];
  if (filter.mineId) {
    where.push('c.owner_id = ?');
    params.push(filter.mineId);
  }
  const rows = db
    .prepare(
      `SELECT c.id, c.legal_name, c.next_review_on AS "on", c.owner_id, u.display_name AS owner_name
       FROM companies c LEFT JOIN users u ON u.id = c.owner_id
       WHERE ${where.join(' AND ')}`,
    )
    .all(...params) as {
    id: string;
    legal_name: string;
    on: string;
    owner_id: string | null;
    owner_name: string | null;
  }[];
  return rows.map((row) => ({
    kind: 'company_review',
    on: row.on,
    title: row.legal_name,
    detail: 'Relationship review',
    href: companyPath(row.id),
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    loanId: null,
    companyId: row.id,
    contactId: null,
    product: null,
    balanceCents: null,
  }));
}

/** Maturities, annual reviews, ticklers, relationship reviews and membership anniversaries, earliest first; overdue ones come first. */
export function listKeyDates(db: DatabaseSync, filter: KeyDateFilter): KeyDate[] {
  const end = addDays(filter.today, filter.days);
  const wants = (kind: KeyDateKind) => !filter.kind || filter.kind === kind;
  const all = [
    ...(wants('maturity') ? loanDates(db, 'maturity', filter, end) : []),
    ...(wants('review') ? loanDates(db, 'review', filter, end) : []),
    ...(wants('tickler') ? loanDates(db, 'tickler', filter, end) : []),
    ...(wants('company_review') ? companyReviewDates(db, filter, end) : []),
    ...(wants('anniversary') ? anniversaryDates(db, filter.today, end, filter.mineId) : []),
  ];
  return all
    .filter((date) => date.on <= end)
    .filter((date) => !filter.upcomingOnly || date.on >= filter.today)
    .sort(
      (left, right) => left.on.localeCompare(right.on) || left.title.localeCompare(right.title),
    );
}

import type { DatabaseSync } from 'node:sqlite';
import { companyPath, contactPath, loanPath } from '../http/paths.ts';

export type KeyDateKind = 'maturity' | 'review' | 'anniversary';

export type KeyDate = {
  kind: KeyDateKind;
  on: string;
  title: string;
  detail: string;
  href: string;
  /** The loan officer, or the owner of the member; empty when unassigned. */
  ownerId: string | null;
  ownerName: string | null;
};

/** An ISO date some days later (or earlier, when negative). */
export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);
}

export const KEY_DATE_WINDOWS = [30, 60, 90, 180] as const;

export type KeyDateFilter = {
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
  legal_name: string;
  maturity_on: string | null;
  next_review_on: string | null;
  officer_id: string | null;
  officer_name: string | null;
};

function loanDates(db: DatabaseSync): KeyDate[] {
  const rows = db
    .prepare(
      `SELECT l.id, l.loan_number, c.legal_name, l.maturity_on, l.next_review_on, l.officer_id,
              u.display_name AS officer_name
       FROM loans l
       JOIN companies c ON c.id = l.borrower_company_id
       LEFT JOIN users u ON u.id = l.officer_id
       WHERE l.closed_on IS NULL AND (l.maturity_on IS NOT NULL OR l.next_review_on IS NOT NULL)`,
    )
    .all() as LoanDateRow[];
  const dates: KeyDate[] = [];
  for (const row of rows) {
    const base = {
      title: row.legal_name,
      href: loanPath(row.id),
      ownerId: row.officer_id,
      ownerName: row.officer_name,
    };
    const loan = row.loan_number ? `Loan ${row.loan_number}` : 'Loan';
    if (row.maturity_on) {
      dates.push({ ...base, kind: 'maturity', on: row.maturity_on, detail: `${loan} matures` });
    }
    if (row.next_review_on) {
      dates.push({
        ...base,
        kind: 'review',
        on: row.next_review_on,
        detail: `${loan} annual review`,
      });
    }
  }
  return dates;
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

function membershipRows(db: DatabaseSync): MembershipRow[] {
  return db
    .prepare(
      `SELECT m.member_number, m.opened_on, m.company_id, m.contact_id,
              COALESCE(c.legal_name, p.display_name) AS name,
              COALESCE(c.owner_id, p.owner_id) AS owner_id, u.display_name AS owner_name
       FROM memberships m
       LEFT JOIN companies c ON c.id = m.company_id AND c.archived_at IS NULL
       LEFT JOIN contacts p ON p.id = m.contact_id AND p.archived_at IS NULL
       LEFT JOIN users u ON u.id = COALESCE(c.owner_id, p.owner_id)
       WHERE m.closed_on IS NULL AND COALESCE(c.legal_name, p.display_name) IS NOT NULL`,
    )
    .all() as MembershipRow[];
}

function anniversaryDates(db: DatabaseSync, today: string, end: string): KeyDate[] {
  const dates: KeyDate[] = [];
  for (const row of membershipRows(db)) {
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
    });
  }
  return dates;
}

/** Maturities, annual reviews and membership anniversaries, earliest first; overdue ones come first. */
export function listKeyDates(db: DatabaseSync, filter: KeyDateFilter): KeyDate[] {
  const end = addDays(filter.today, filter.days);
  const all = [...loanDates(db), ...anniversaryDates(db, filter.today, end)];
  return all
    .filter((date) => date.on <= end)
    .filter((date) => !filter.upcomingOnly || date.on >= filter.today)
    .filter((date) => !filter.kind || date.kind === filter.kind)
    .filter((date) => !filter.mineId || date.ownerId === filter.mineId)
    .sort(
      (left, right) => left.on.localeCompare(right.on) || left.title.localeCompare(right.title),
    );
}

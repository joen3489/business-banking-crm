import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { COMPANY_ROLES, labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { contactPath, memberPath } from '../paths.ts';
import { emailLink, phoneLink } from './contact-links.ts';
import { card } from './layout-widgets.ts';

export type LoanPerson = {
  id: string;
  name: string;
  role: string;
  email: string | null;
  phone: string | null;
  /** Works at the borrower, as opposed to only guaranteeing the loan. */
  atBorrower: boolean;
};

const PRIMARY_METHOD = `(SELECT m.value FROM contact_methods m
  WHERE m.contact_id = p.id AND m.kind = '%KIND%' AND m.is_primary = 1)`;
const METHODS = `${PRIMARY_METHOD.replace('%KIND%', 'email')} AS email,
  ${PRIMARY_METHOD.replace('%KIND%', 'phone')} AS phone`;

/** Company roles in the order a banker reaches for them: owner first, outside advisers last. */
function roleRank(role: string): number {
  const index = COMPANY_ROLES.findIndex(([key]) => key === role);
  return index === -1 ? COMPANY_ROLES.length : index;
}

/** The borrower's current, unarchived people, owners first; ended roles and archived people never show. */
function borrowerPeople(db: DatabaseSync, companyId: string | null): LoanPerson[] {
  if (companyId === null) {
    return [];
  }
  const rows = db
    .prepare(
      `SELECT p.id, p.display_name AS name, cc.role, ${METHODS}
       FROM company_contacts cc JOIN contacts p ON p.id = cc.contact_id
       WHERE cc.company_id = ? AND cc.ended_on IS NULL AND p.archived_at IS NULL
       ORDER BY p.display_name COLLATE NOCASE, p.id`,
    )
    .all(companyId) as Omit<LoanPerson, 'atBorrower'>[];
  const ranked = [...rows].sort((left, right) => roleRank(left.role) - roleRank(right.role));
  return ranked.map((row) => ({
    ...row,
    role: labelOf(COMPANY_ROLES, row.role),
    atBorrower: true,
  }));
}

/** Contacts guaranteeing the loan (already checked visible by the page), unarchived only. */
function guarantorPeople(db: DatabaseSync, loanId: string): LoanPerson[] {
  const rows = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} p.id, p.display_name AS name, 'Guarantor' AS role, ${METHODS}
       FROM loan_guarantors g JOIN contacts p ON p.id = g.contact_id
       WHERE g.loan_id = ? AND p.archived_at IS NULL
       ORDER BY p.display_name COLLATE NOCASE, p.id`,
    )
    .all(loanId) as Omit<LoanPerson, 'atBorrower'>[];
  return rows.map((row) => ({ ...row, atBorrower: false }));
}

/** One line per person: a person at the borrower who also guarantees shows both roles. */
export function loanPeople(
  db: DatabaseSync,
  loan: { id: string; borrower_company_id: string | null },
): LoanPerson[] {
  const people = new Map<string, LoanPerson>();
  for (const person of [
    ...borrowerPeople(db, loan.borrower_company_id),
    ...guarantorPeople(db, loan.id),
  ]) {
    const seen = people.get(person.id);
    people.set(person.id, seen ? { ...seen, role: `${seen.role}, ${person.role}` } : person);
  }
  return [...people.values()];
}

/** The address "Email borrower" writes to: the first person at the borrower with an email. */
export function borrowerEmail(people: LoanPerson[]): string | null {
  return people.find((person) => person.email && person.atBorrower)?.email ?? null;
}

function personItem(person: LoanPerson): SafeHtml {
  const reach = [phoneLink(person.phone), emailLink(person.email)].filter((link) => link !== '');
  return html`<li>
    <a href="${contactPath(person.id)}">${person.name}</a>
    <span class="sub">${person.role}</span>
    ${reach.length ? html`<span class="loan-reach">${reach}</span>` : ''}
  </li>`;
}

/** The side column's People card: who to call about this loan. */
export function loanPeopleCard(people: LoanPerson[]): SafeHtml {
  const body = people.length
    ? html`<ul class="loan-people">
        ${people.map(personItem)}
      </ul>`
    : html`<p class="muted">No people recorded at the borrower yet.</p>`;
  return card('People', body);
}

/** The borrower's membership page: the open membership, else the most recent one. */
export function borrowerMemberLink(db: DatabaseSync, companyId: string | null): SafeHtml | '' {
  if (companyId === null) {
    return '';
  }
  const member = db
    .prepare(
      `SELECT id, member_number FROM memberships
       WHERE company_id = ? AND archived_at IS NULL
       ORDER BY closed_on IS NOT NULL, opened_on DESC, id LIMIT 1`,
    )
    .get(companyId) as { id: string; member_number: string } | undefined;
  return member
    ? html`<p>Member: <a href="${memberPath(member.id)}">${member.member_number}</a></p>`
    : '';
}

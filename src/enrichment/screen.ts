import type { DatabaseSync } from 'node:sqlite';
import { sensitiveReason } from '../domain/sensitive.ts';
import type { CompanyQuery } from './types.ts';

/** The one sentence a refused lookup carries. It never quotes the value that tripped the screen. */
export const OUTBOUND_REFUSAL =
  'The company name holds a number that must not leave the credit union; fix the name first';

const EIN_SHAPE = /\d{2}-\d{7}|\d{9}/;
const LONG_DIGIT_RUN = /\d{6,}/;
const DOLLAR_AMOUNT = /\$\s?\d/;

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when `number` stands alone inside `text`, not as part of a longer word or number. */
function holdsNumber(text: string, number: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9])${escaped(number)}(?![A-Za-z0-9])`, 'i').test(text);
}

function holdsKnownNumber(db: DatabaseSync, companyId: string, text: string): boolean {
  const own = db
    .prepare(
      'SELECT member_number AS number FROM memberships WHERE company_id = ? AND archived_at IS NULL',
    )
    .all(companyId) as { number: string }[];
  // Loan numbers of any team: this is a system check, not a view of the actor's own work.
  const loans = db
    .prepare(
      `SELECT loan_number AS number FROM loans
       WHERE loan_number IS NOT NULL AND length(loan_number) > 0
         AND instr(lower(?), lower(loan_number)) > 0`,
    )
    .all(text) as { number: string }[];
  return [...own, ...loans].some((row) => row.number && holdsNumber(text, row.number));
}

function looksLikeNumber(text: string): boolean {
  return (
    sensitiveReason(text) !== null ||
    EIN_SHAPE.test(text) ||
    LONG_DIGIT_RUN.test(text) ||
    DOLLAR_AMOUNT.test(text)
  );
}

/**
 * The outbound screen: the sentence to refuse with when the company's name or domain holds
 * something that must not leave the credit union (a tax ID, account, member or loan number, a long
 * digit run or a dollar amount); null when both are clean. Every lookup that sends a company's name
 * or domain, company or people, runs it before anything is logged as pending.
 */
export function outboundRefusal(
  db: DatabaseSync,
  companyId: string,
  query: Pick<CompanyQuery, 'name' | 'domain'>,
): string | null {
  const texts = [query.name, query.domain ?? ''];
  const tripped = texts.some(
    (text) => looksLikeNumber(text) || holdsKnownNumber(db, companyId, text),
  );
  return tripped ? OUTBOUND_REFUSAL : null;
}

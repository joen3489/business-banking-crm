import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';

/**
 * What a call or meeting was for, so a calling program can be managed by mix. A fixed list: the
 * default rule and the Banker activity report name each value.
 */
export const CALL_TYPES = [
  ['prospect', 'Prospect'],
  ['existing_member', 'Existing member'],
  ['referral_source', 'Referral source'],
  ['review', 'Review'],
] as const;

export type CallType = (typeof CALL_TYPES)[number][0];

export const CALL_TYPE_KEYS = CALL_TYPES.map(([key]) => key) as [CallType, ...CallType[]];

/** The label for a stored call type; empty when none was recorded. */
export function callTypeLabel(value: string | null): string {
  return CALL_TYPES.find(([key]) => key === value)?.[1] ?? '';
}

/** The records a call is logged against, by the activity log's input keys. */
export type CallTargets = {
  companyId?: string | null;
  contactId?: string | null;
  dealId?: string | null;
  loanId?: string | null;
  referralSourceId?: string | null;
};

/** Deals and loans are read through the viewer's sight; a hidden one leads to no company. */
const companyOf = (sight: Sight): [keyof CallTargets, string][] => [
  ['companyId', 'SELECT lifecycle FROM companies WHERE id = ?'],
  [
    'dealId',
    `SELECT c.lifecycle FROM deals d JOIN companies c ON c.id = d.company_id
     WHERE d.id = ? AND ${visibleSql(sight, 'deals', 'd')}`,
  ],
  [
    'loanId',
    `SELECT c.lifecycle FROM loans l JOIN companies c ON c.id = l.borrower_company_id
     WHERE l.id = ? AND ${visibleSql(sight, 'loans', 'l')}`,
  ],
  [
    'contactId',
    `SELECT coalesce(
       (SELECT c.lifecycle FROM company_contacts m JOIN companies c ON c.id = m.company_id
        WHERE m.contact_id = t.id AND m.ended_on IS NULL
        ORDER BY c.legal_name COLLATE NOCASE, m.id LIMIT 1),
       t.lifecycle) AS lifecycle
     FROM contacts t WHERE t.id = ?`,
  ],
];

/** The lifecycle of the first company the targets lead to (the company, a deal's, a loan's, a person's). */
function lifecycleOf(db: DatabaseSync, sight: Sight, targets: CallTargets): string | null {
  for (const [key, sql] of companyOf(sight)) {
    const id = targets[key];
    const row = id
      ? (db.prepare(sql).get(id) as { lifecycle: string | null } | undefined)
      : undefined;
    if (row?.lifecycle) {
      return row.lifecycle;
    }
  }
  return null;
}

/**
 * The call type a call gets when the banker does not choose one: a referral source's call is a
 * referral source call; otherwise a member company's is an existing member call and anything else
 * a prospect call. A review is only ever chosen (or set by a template).
 */
export function defaultCallType(db: DatabaseSync, sight: Sight, targets: CallTargets): CallType {
  if (targets.referralSourceId) {
    return 'referral_source';
  }
  return lifecycleOf(db, sight, targets) === 'member' ? 'existing_member' : 'prospect';
}

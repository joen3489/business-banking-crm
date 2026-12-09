import { z } from 'zod';

/**
 * Vocabularies checked in zod, not in SQL, so a new value needs no table rebuild. Each is a list
 * of [value, label] pairs: the value is stored, the label is shown.
 */
export type Vocabulary = readonly (readonly [string, string])[];

function values(vocabulary: Vocabulary): [string, ...string[]] {
  return vocabulary.map(([value]) => value) as [string, ...string[]];
}

/** A zod enum over a vocabulary's stored values. */
export function vocabField(vocabulary: Vocabulary) {
  return z.enum(values(vocabulary));
}

/** The label for a stored value, or the value itself when unknown (older data). */
export function labelOf(vocabulary: Vocabulary, value: string | null): string {
  if (value === null) {
    return '';
  }
  return vocabulary.find(([key]) => key === value)?.[1] ?? value;
}

export const ENTITY_TYPES: Vocabulary = [
  ['llc', 'LLC'],
  ['s_corp', 'S corporation'],
  ['c_corp', 'C corporation'],
  ['partnership', 'Partnership'],
  ['sole_proprietor', 'Sole proprietor'],
  ['nonprofit', 'Nonprofit'],
  ['trust', 'Trust'],
  ['other', 'Other'],
];

export const COMPANY_ROLES: Vocabulary = [
  ['owner', 'Owner'],
  ['officer', 'Officer'],
  ['cfo', 'CFO'],
  ['controller', 'Controller'],
  ['bookkeeper', 'Bookkeeper'],
  ['outside_cpa', 'Outside CPA'],
  ['outside_attorney', 'Outside attorney'],
  ['employee', 'Employee'],
  ['other', 'Other'],
];

export const DEAL_ROLES: Vocabulary = [
  ['decision_maker', 'Decision maker'],
  ['borrower_signer', 'Borrower signer'],
  ['guarantor', 'Guarantor'],
  ['financial_contact', 'Financial contact'],
  ['outside_cpa', 'Outside CPA'],
  ['outside_attorney', 'Outside attorney'],
  ['referrer', 'Referrer'],
  ['influencer', 'Influencer'],
  ['other', 'Other'],
];

export const PRODUCTS: Vocabulary = [
  ['term_loan', 'Term loan'],
  ['line_of_credit', 'Line of credit'],
  ['commercial_real_estate', 'Commercial real estate'],
  ['equipment', 'Equipment'],
  ['sba_7a', 'SBA 7(a)'],
  ['sba_504', 'SBA 504'],
  ['deposits', 'Deposits'],
  ['treasury_management', 'Treasury management'],
  ['other', 'Other'],
];

/** The member's outcome, never a credit decision. */
export const LOST_REASONS: Vocabulary = [
  ['chose_another_lender', 'Chose another lender'],
  ['withdrew', 'Withdrew'],
  ['referred_elsewhere', 'Referred elsewhere'],
  ['no_response', 'Stopped responding'],
  ['duplicate_or_test', 'Duplicate or test'],
  ['other', 'Other'],
];

export const REFERRAL_KINDS: Vocabulary = [
  ['cpa', 'CPA'],
  ['attorney', 'Attorney'],
  ['broker', 'Broker'],
  ['existing_member', 'Existing member'],
  ['employee', 'Employee'],
  ['partner_lender', 'Partner lender'],
  ['website', 'Website'],
  ['event', 'Event'],
  ['campaign', 'Campaign'],
  ['other', 'Other'],
];

export const TASK_TYPES: Vocabulary = [
  ['call', 'Call'],
  ['email', 'Email'],
  ['follow_up', 'Follow-up'],
  ['document_request', 'Document request'],
  ['annual_review', 'Annual review'],
  ['referral_thanks', 'Thank the referrer'],
  ['other', 'Other'],
];

export const CALL_OUTCOMES: Vocabulary = [
  ['connected', 'Connected'],
  ['left_voicemail', 'Left voicemail'],
  ['no_answer', 'No answer'],
  ['wrong_number', 'Wrong number'],
];

export const PAYMENT_FREQUENCIES: Vocabulary = [
  ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'],
  ['semiannual', 'Semiannual'],
  ['annual', 'Annual'],
  ['at_maturity', 'At maturity'],
];

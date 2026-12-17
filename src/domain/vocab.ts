import { z } from 'zod';
import {
  activeChoices,
  defineList,
  isArchivedChoice,
  listNameOf,
  noteArchivedUse,
  storedLabel,
} from './choices.ts';
import type { Vocabulary } from './choices.ts';

export type { Vocabulary } from './choices.ts';

/**
 * Vocabularies checked in zod, not in SQL, so a new value needs no table rebuild. Each is a list
 * of [value, label] pairs: the value is stored, the label is shown. These constants are the seed
 * of the `choice_values` table (migration 0013) and the fallback when a database has no rows;
 * once the table is seeded, admins change the lists in the app and the table is what the helpers
 * below read.
 */

/**
 * A zod check over a vocabulary's stored values. A new value must be active. An archived value
 * passes only so the gateway can accept it when the record being updated already holds it.
 */
export function vocabField(vocabulary: Vocabulary) {
  return z.string().superRefine((value, context) => {
    const active = activeChoices(vocabulary);
    if (active.some(([key]) => key === value)) {
      return;
    }
    const label = storedLabel(vocabulary, value);
    const list = listNameOf(vocabulary);
    if (label !== null && list && isArchivedChoice(vocabulary, value)) {
      noteArchivedUse({ list, value, label });
      return;
    }
    context.addIssue({
      code: 'custom',
      message: `must be one of: ${active.map(([, text]) => text).join(', ')}`,
    });
  });
}

/** The label for a stored value (archived values keep theirs), or the value itself when unknown. */
export function labelOf(vocabulary: Vocabulary, value: string | null): string {
  if (value === null) {
    return '';
  }
  return storedLabel(vocabulary, value) ?? value;
}

export const ENTITY_TYPES: Vocabulary = defineList('entity_type', [
  ['llc', 'LLC'],
  ['s_corp', 'S corporation'],
  ['c_corp', 'C corporation'],
  ['partnership', 'Partnership'],
  ['sole_proprietor', 'Sole proprietor'],
  ['nonprofit', 'Nonprofit'],
  ['trust', 'Trust'],
  ['vendor', 'Vendor'],
  ['other', 'Other'],
]);

export const COMPANY_ROLES: Vocabulary = defineList('company_role', [
  ['owner', 'Owner'],
  ['officer', 'Officer'],
  ['cfo', 'CFO'],
  ['controller', 'Controller'],
  ['bookkeeper', 'Bookkeeper'],
  ['outside_cpa', 'Outside CPA'],
  ['outside_attorney', 'Outside attorney'],
  ['employee', 'Employee'],
  ['other', 'Other'],
]);

export const DEAL_ROLES: Vocabulary = defineList('deal_role', [
  ['decision_maker', 'Decision maker'],
  ['borrower_signer', 'Borrower signer'],
  ['guarantor', 'Guarantor'],
  ['financial_contact', 'Financial contact'],
  ['outside_cpa', 'Outside CPA'],
  ['outside_attorney', 'Outside attorney'],
  ['referrer', 'Referrer'],
  ['influencer', 'Influencer'],
  ['borrower', 'Borrower'],
  ['broker', 'Broker'],
  ['other', 'Other'],
]);

/**
 * The seed of the product catalog (`products`, migration 0059) and the fallback for a database
 * without it. Admins manage the catalog on Settings, Products; see `src/domain/products.ts`.
 */
export const PRODUCTS: Vocabulary = defineList('product', [
  ['sba_7a', 'SBA 7(a)'],
  ['sba_504', 'SBA 504'],
  ['sba_express', 'SBA Express'],
  ['commercial_real_estate', 'Owner-occupied commercial real estate'],
  ['investment_real_estate', 'Investment real estate'],
  ['construction', 'Construction'],
  ['line_of_credit', 'Conventional line of credit'],
  ['working_capital', 'Working capital loan'],
  ['equipment', 'Equipment loan'],
  ['term_loan', 'Term loan'],
  ['vehicle_fleet', 'Vehicle or fleet loan'],
  ['business_credit_card', 'Business credit card'],
  ['merchant_processing', 'Merchant processing'],
  ['deposits', 'Operating deposits'],
  ['savings_money_market', 'Savings or money market'],
  ['certificates_of_deposit', 'Certificates of deposit'],
  ['treasury_management', 'Cash management services (ACH, wires, remote deposit, positive pay)'],
  ['payroll_services', 'Payroll services'],
  ['other', 'Other lending'],
  ['other_service', 'Other service'],
]);

export const PRODUCT_FAMILIES: Vocabulary = defineList('product_family', [
  ['sba_lending', 'SBA lending'],
  ['conventional_lending', 'Conventional lending'],
  ['commercial_real_estate', 'Commercial real estate'],
  ['deposits', 'Deposits'],
  ['treasury', 'Treasury and cash management'],
  ['cards', 'Cards'],
  ['merchant_services', 'Merchant services'],
  ['other', 'Other'],
]);

/** The member's outcome, never a credit decision. */
export const LOST_REASONS: Vocabulary = defineList('lost_reason', [
  ['chose_another_lender', 'Chose another lender'],
  ['withdrew', 'Withdrew'],
  ['referred_elsewhere', 'Referred elsewhere'],
  ['no_response', 'Stopped responding'],
  ['duplicate_or_test', 'Duplicate or test'],
  ['other', 'Other'],
]);

export const REFERRAL_KINDS: Vocabulary = defineList('referral_kind', [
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
]);

export const TASK_TYPES: Vocabulary = defineList('task_type', [
  ['call', 'Call'],
  ['email', 'Email'],
  ['follow_up', 'Follow-up'],
  ['document_request', 'Document request'],
  ['annual_review', 'Annual review'],
  ['referral_thanks', 'Thank the referrer'],
  ['other', 'Other'],
]);

export const CALL_OUTCOMES: Vocabulary = defineList('call_outcome', [
  ['connected', 'Connected'],
  ['left_voicemail', 'Left voicemail'],
  ['no_answer', 'No answer'],
  ['wrong_number', 'Wrong number'],
]);

export const PAYMENT_FREQUENCIES: Vocabulary = defineList('payment_frequency', [
  ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'],
  ['semiannual', 'Semiannual'],
  ['annual', 'Annual'],
  ['at_maturity', 'At maturity'],
]);

export const DEAL_FOLDER_SUBFOLDERS: Vocabulary = defineList('deal_folder_subfolders', [
  ['financials', 'Financials'],
  ['tax_returns', 'Tax returns'],
  ['legal', 'Legal'],
  ['collateral', 'Collateral'],
  ['correspondence', 'Correspondence'],
]);

/**
 * Starter items for a deal's document request list, one list per lending family (migration 0070).
 * Admins change them on Settings, Choice lists; the add form offers the deal's family's items.
 */
export const REQUEST_STARTERS_SBA: Vocabulary = defineList('request_starters_sba', [
  ['business_tax_returns', 'Business tax returns, last 3 years'],
  ['personal_tax_returns', 'Personal tax returns, each guarantor'],
  ['personal_financial_statement', 'Personal financial statement (SBA 413)'],
  ['interim_financials', 'Interim financial statements'],
  ['debt_schedule', 'Business debt schedule'],
  ['sba_form_1919', 'SBA Form 1919'],
  ['projections', 'Business plan and projections'],
]);

export const REQUEST_STARTERS_CONVENTIONAL: Vocabulary = defineList(
  'request_starters_conventional',
  [
    ['business_tax_returns', 'Business tax returns, last 3 years'],
    ['year_end_financials', 'Year-end financial statements'],
    ['interim_financials', 'Interim financial statements'],
    ['receivables_aging', 'Accounts receivable aging'],
    ['personal_financial_statement', 'Personal financial statement, each guarantor'],
  ],
);

export const REQUEST_STARTERS_CRE: Vocabulary = defineList('request_starters_cre', [
  ['rent_roll', 'Rent roll'],
  ['operating_statements', 'Property operating statements, 2 years'],
  ['purchase_contract', 'Purchase contract'],
  ['environmental_questionnaire', 'Environmental questionnaire'],
  ['business_tax_returns', 'Business tax returns, last 3 years'],
]);

/** The starter list for each product family that has one. */
export const REQUEST_STARTERS_BY_FAMILY: Record<string, Vocabulary> = {
  sba_lending: REQUEST_STARTERS_SBA,
  conventional_lending: REQUEST_STARTERS_CONVENTIONAL,
  commercial_real_estate: REQUEST_STARTERS_CRE,
};

/** Where a prospect stands. Not now and Converted are named by the code (locked). */
export const PROSPECT_STATUSES: Vocabulary = defineList('prospect_status', [
  ['new', 'New'],
  ['researching', 'Researching'],
  ['contacted', 'Contacted'],
  ['responded', 'Responded'],
  ['meeting_set', 'Meeting set'],
  ['not_now', 'Not now'],
  ['converted', 'Converted'],
]);

/** What a vendor company does for the business group; a vendor may work in several. */
export const VENDOR_CATEGORIES: Vocabulary = defineList('vendor_category', [
  ['appraiser', 'Appraiser'],
  ['environmental', 'Environmental'],
  ['title', 'Title'],
  ['attorney', 'Attorney'],
  ['cpa', 'CPA'],
  ['insurance', 'Insurance'],
  ['surveyor', 'Surveyor'],
  ['other', 'Other'],
]);

/** What a loan tickler asks the borrower for. Other is named by the code (locked). */
export const TICKLER_KINDS: Vocabulary = defineList('tickler_kind', [
  ['annual_financials', 'Annual financial statements'],
  ['interim_financials', 'Interim financial statements'],
  ['tax_returns', 'Tax returns'],
  ['insurance', 'Insurance certificate'],
  ['rent_roll', 'Rent roll'],
  ['borrowing_base', 'Borrowing base certificate'],
  ['ucc_continuation', 'UCC continuation'],
  ['site_visit', 'Site visit'],
  ['other', 'Other'],
]);

/** Which lender a member chose when a deal was lost to another lender. Other is locked. */
export const COMPETITORS: Vocabulary = defineList('competitor', [
  ['another_bank', 'Another bank'],
  ['another_credit_union', 'Another credit union'],
  ['online_lender', 'Online lender'],
  ['other', 'Other'],
]);

/** What secures a loan or a lending deal; the concentration report groups by it. Other is locked. */
export const COLLATERAL_TYPES: Vocabulary = defineList('collateral_type', [
  ['real_estate_owner', 'Real estate, owner-occupied'],
  ['real_estate_investment', 'Real estate, investment'],
  ['equipment', 'Equipment'],
  ['receivables_inventory', 'Receivables and inventory'],
  ['vehicles', 'Vehicles'],
  ['cash_securities', 'Cash and securities'],
  ['blanket_lien', 'Blanket lien on business assets'],
  ['unsecured', 'Unsecured'],
  ['other', 'Other'],
]);

/** A company's relationship tier; each tier has a contact cadence (`relationship_tier_cadences`). */
export const RELATIONSHIP_TIERS: Vocabulary = defineList('relationship_tier', [
  ['a', 'A'],
  ['b', 'B'],
  ['c', 'C'],
]);

/** The roles of a company's relationship team, beside its relationship manager. */
export const TEAM_ROLES: Vocabulary = defineList('team_role', [
  ['secondary_banker', 'Secondary banker'],
  ['treasury_officer', 'Treasury management officer'],
  ['credit_analyst', 'Credit analyst'],
  ['branch_contact', 'Branch contact'],
]);

/**
 * Values fixed by a CHECK in the schema. They are not admin lists (no `choice_values` rows); the
 * report builder uses them for choice pickers, and a test keeps each equal to its CHECK.
 */
export const TASK_STATUSES: Vocabulary = [
  ['open', 'Open'],
  ['done', 'Done'],
  ['cancelled', 'Cancelled'],
];

export const TASK_PRIORITIES: Vocabulary = [
  ['low', 'Low'],
  ['normal', 'Normal'],
  ['high', 'High'],
];

export const LOAN_STATUSES: Vocabulary = [
  ['pending', 'Pending'],
  ['booked', 'Booked'],
  ['paid_off', 'Paid off'],
  ['charged_off', 'Charged off'],
];

export const LIFECYCLE_STAGES: Vocabulary = [
  ['prospect', 'Prospect'],
  ['member', 'Member'],
  ['former_member', 'Former member'],
];

export const ACTIVITY_KINDS: Vocabulary = [
  ['email', 'Email'],
  ['call', 'Call'],
  ['meeting', 'Meeting'],
  ['note', 'Note'],
];

export const ACTIVITY_ORIGINS: Vocabulary = [
  ['manual', 'Entered by hand'],
  ['outlook', 'Outlook'],
  ['concept', 'Concept intake'],
  ['import', 'Import'],
];

export const ACTIVITY_DIRECTIONS: Vocabulary = [
  ['inbound', 'Inbound'],
  ['outbound', 'Outbound'],
];

/** The lists admins manage, in the order the Choice lists page shows them. */
export const CHOICE_LISTS: readonly { name: string; title: string; vocabulary: Vocabulary }[] = [
  { name: 'entity_type', title: 'Company types', vocabulary: ENTITY_TYPES },
  { name: 'company_role', title: 'Roles at a company', vocabulary: COMPANY_ROLES },
  { name: 'deal_role', title: 'Deal roles', vocabulary: DEAL_ROLES },
  { name: 'product_family', title: 'Product families', vocabulary: PRODUCT_FAMILIES },
  { name: 'lost_reason', title: 'Lost reasons', vocabulary: LOST_REASONS },
  { name: 'referral_kind', title: 'Referral source kinds', vocabulary: REFERRAL_KINDS },
  { name: 'task_type', title: 'Task types', vocabulary: TASK_TYPES },
  { name: 'call_outcome', title: 'Call outcomes', vocabulary: CALL_OUTCOMES },
  { name: 'payment_frequency', title: 'Payment frequencies', vocabulary: PAYMENT_FREQUENCIES },
  {
    name: 'deal_folder_subfolders',
    title: 'Deal folder subfolders',
    vocabulary: DEAL_FOLDER_SUBFOLDERS,
  },
  {
    name: 'request_starters_sba',
    title: 'Document requests: SBA lending',
    vocabulary: REQUEST_STARTERS_SBA,
  },
  {
    name: 'request_starters_conventional',
    title: 'Document requests: conventional lending',
    vocabulary: REQUEST_STARTERS_CONVENTIONAL,
  },
  {
    name: 'request_starters_cre',
    title: 'Document requests: commercial real estate',
    vocabulary: REQUEST_STARTERS_CRE,
  },
  { name: 'prospect_status', title: 'Prospect statuses', vocabulary: PROSPECT_STATUSES },
  { name: 'vendor_category', title: 'Vendor categories', vocabulary: VENDOR_CATEGORIES },
  { name: 'tickler_kind', title: 'Tickler kinds', vocabulary: TICKLER_KINDS },
  { name: 'collateral_type', title: 'Collateral types', vocabulary: COLLATERAL_TYPES },
  { name: 'relationship_tier', title: 'Relationship tiers', vocabulary: RELATIONSHIP_TIERS },
  { name: 'team_role', title: 'Relationship team roles', vocabulary: TEAM_ROLES },
  { name: 'competitor', title: 'Competing lenders', vocabulary: COMPETITORS },
];

import type { DatabaseSync } from 'node:sqlite';
import { PAYMENT_FREQUENCIES, PRODUCTS } from '../../domain/vocab.ts';
import type { FieldSpec } from '../forms.ts';
import type { SafeHtml } from '../html.ts';
import {
  companyOptions,
  dateField,
  moneyField,
  selectField,
  textField,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';
import { collateralTypeField } from './deal-terms.ts';

/** The columns of a loan the edit and booking forms share; absent values show blank. */
export type LoanFormValues = {
  loan_number?: string | null;
  borrower_company_id?: string | null;
  product?: string | null;
  original_amount_cents?: number | null;
  rate_bps?: number | null;
  rate_type?: string | null;
  rate_index?: string | null;
  margin_bps?: number | null;
  originated_on?: string | null;
  maturity_on?: string | null;
  payment_frequency?: string | null;
  collateral?: string | null;
  collateral_type?: string | null;
  participation?: string | null;
  participation_share_bps?: number | null;
  sba_guaranty_bps?: number | null;
  status?: string | null;
  officer_id?: string | null;
  next_review_on?: string | null;
};

/** How the shared term fields are read from a posted form. */
export const TERM_SPEC: FieldSpec = {
  loanNumber: 'text',
  rateBasisPoints: 'percent',
  rateType: 'text',
  rateIndex: 'text',
  marginBasisPoints: 'percent',
  originatedOn: 'text',
  maturityOn: 'text',
  paymentFrequency: 'text',
  collateral: 'text',
  collateralType: 'text',
  participation: 'text',
  participationShareBasisPoints: 'percent',
  sbaGuarantyBasisPoints: 'percent',
  status: 'text',
  officerId: 'text',
  nextReviewOn: 'text',
};

export const CREATE_SPEC: FieldSpec = {
  ...TERM_SPEC,
  borrowerCompanyId: 'text',
  product: 'text',
  originalAmountCents: 'dollars',
};

export const UPDATE_SPEC: FieldSpec = {
  ...TERM_SPEC,
  product: 'text',
  originalAmountCents: 'dollars',
};

function percentField(label: string, name: string, basisPoints: number | null | undefined) {
  const value =
    basisPoints === null || basisPoints === undefined ? '' : (basisPoints / 100).toFixed(2);
  return textField(label, name, value, { max: 10 });
}

const RATE_TYPES: Option[] = [
  ['fixed', 'Fixed'],
  ['variable', 'Variable'],
];

const PARTICIPATIONS: Option[] = [
  ['sold', 'Participation sold'],
  ['bought', 'Participation bought'],
];

const OPEN_STATUSES: Option[] = [
  ['booked', 'Booked'],
  ['pending', 'Pending'],
];

/** Fields for the terms every loan form shares, in display order. */
export function termFields(
  db: DatabaseSync,
  values: LoanFormValues,
  defaultOfficer: string,
  officers: Option[] = userOptions(db),
) {
  return [
    textField('Loan number', 'loanNumber', values.loan_number, { max: 40 }),
    selectField('Status', 'status', OPEN_STATUSES, values.status ?? 'booked'),
    percentField('Rate (%)', 'ratePercent', values.rate_bps),
    selectField('Rate type', 'rateType', RATE_TYPES, values.rate_type ?? '', 'Not set'),
    textField('Index', 'rateIndex', values.rate_index, { max: 60 }),
    percentField('Margin (%)', 'marginPercent', values.margin_bps),
    dateField('Originated', 'originatedOn', values.originated_on),
    dateField('Matures', 'maturityOn', values.maturity_on),
    selectField(
      'Payments',
      'paymentFrequency',
      vocabOptions(PAYMENT_FREQUENCIES, values.payment_frequency),
      values.payment_frequency ?? '',
      'Not set',
    ),
    percentField('SBA guaranty (%)', 'sbaGuarantyPercent', values.sba_guaranty_bps),
    selectField(
      'Officer',
      'officerId',
      officers,
      values.officer_id ?? defaultOfficer,
      'Unassigned',
    ),
    dateField('Next annual review', 'nextReviewOn', values.next_review_on),
    textField('Collateral', 'collateral', values.collateral, { max: 500 }),
    collateralTypeField(values.collateral_type),
    selectField(
      'Participation',
      'participation',
      PARTICIPATIONS,
      values.participation ?? '',
      'None',
    ),
    percentField('Our share (%)', 'participationSharePercent', values.participation_share_bps),
  ];
}

/** The borrower, product and amount, then the terms: the form for a new or edited loan. */
export function loanFormFields(
  db: DatabaseSync,
  values: LoanFormValues,
  defaultOfficer: string,
  withBorrower: boolean,
  officers: Option[] = userOptions(db),
): SafeHtml[] {
  const borrower = withBorrower
    ? [
        selectField(
          'Borrower (required)',
          'borrowerCompanyId',
          companyOptions(db),
          values.borrower_company_id ?? '',
          'Choose a company',
        ),
      ]
    : [];
  return [
    ...borrower,
    selectField(
      'Product (required)',
      'product',
      vocabOptions(PRODUCTS, values.product),
      values.product ?? 'term_loan',
    ),
    moneyField(
      'Original amount',
      'originalAmountDollars',
      values.original_amount_cents ?? null,
      true,
    ),
    ...termFields(db, values, defaultOfficer, officers),
  ];
}

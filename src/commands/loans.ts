import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { COLLATERAL_TYPES, PAYMENT_FREQUENCIES, PRODUCTS, vocabField } from '../domain/vocab.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { customOnCreate, withCustomValues } from './custom-values.ts';
import { seedFirstReview } from './first-review.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  findRow,
  idField,
  insertRow,
  isoDate,
  nonNegativeCents,
  optionalDate,
  optionalId,
  optionalText,
  outcome,
  refuseIf,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row, Value } from './shared.ts';

type LoanRow = Row & {
  borrower_company_id: string | null;
  status: string;
  originated_on: string | null;
  maturity_on: string | null;
  next_review_on: string | null;
};

const optionalBasisPoints = (max: number) =>
  z
    .number()
    .int()
    .min(0)
    .max(max)
    .nullish()
    .transform((value) => value ?? null);

const openStatus = z.enum(['pending', 'booked']);

/** What became of a maturing loan when it was closed out. */
export const RENEWAL_OUTCOMES = ['renewed', 'paid_off', 'other_lender', 'other'] as const;

/** What a loan carries beyond its borrower, product and amount; shared by create, update and booking. */
const termFields = {
  loanNumber: optionalText(40),
  rateBasisPoints: optionalBasisPoints(100000),
  rateType: z
    .enum(['fixed', 'variable'])
    .nullish()
    .transform((value) => value ?? null),
  rateIndex: optionalText(60),
  marginBasisPoints: optionalBasisPoints(100000),
  originatedOn: optionalDate,
  maturityOn: optionalDate,
  paymentFrequency: vocabField(PAYMENT_FREQUENCIES)
    .nullish()
    .transform((value) => value ?? null),
  collateral: optionalText(500),
  collateralType: vocabField(COLLATERAL_TYPES)
    .nullish()
    .transform((value) => value ?? null),
  participation: z
    .enum(['sold', 'bought'])
    .nullish()
    .transform((value) => value ?? null),
  participationShareBasisPoints: optionalBasisPoints(10000),
  sbaGuarantyBasisPoints: optionalBasisPoints(10000),
  officerId: optionalId,
  nextReviewOn: optionalDate,
};

type Terms = {
  [Key in keyof typeof termFields]: z.output<(typeof termFields)[Key]>;
};

function termValues(terms: Terms): Record<string, Value> {
  return {
    loan_number: terms.loanNumber,
    rate_bps: terms.rateBasisPoints,
    rate_type: terms.rateType,
    rate_index: terms.rateIndex,
    margin_bps: terms.marginBasisPoints,
    originated_on: terms.originatedOn,
    maturity_on: terms.maturityOn,
    payment_frequency: terms.paymentFrequency,
    collateral: terms.collateral,
    collateral_type: terms.collateralType,
    participation: terms.participation,
    participation_share_bps: terms.participation ? terms.participationShareBasisPoints : null,
    sba_guaranty_bps: terms.sbaGuarantyBasisPoints,
    next_review_on: terms.nextReviewOn,
  };
}

function requireExisting(db: DatabaseSync, table: string, id: string | null, label: string): void {
  if (id !== null && !findRow(db, table, id)) {
    throw new AppError(400, `${label} not found.`);
  }
}

/** A participation names our share, above 0% and below 100%; a whole loan names none. */
function checkParticipation(terms: Terms): void {
  const share = terms.participationShareBasisPoints;
  if (terms.participation && (share === null || share < 1 || share > 9999)) {
    throw new AppError(400, 'Give our share of the participation, above 0% and below 100%.');
  }
}

function checkTerms(db: DatabaseSync, terms: Terms, ownId: string | null): void {
  if (terms.originatedOn && terms.maturityOn && terms.maturityOn < terms.originatedOn) {
    throw new AppError(400, 'The maturity date cannot be before the origination date.');
  }
  requireExisting(db, 'users', terms.officerId, 'Officer');
  checkParticipation(terms);
  if (terms.loanNumber !== null) {
    refuseIf(
      db,
      // Loan numbers are unique across every team, so the check deliberately sees all loans.
      `SELECT ${SIGHT_CHECKED} 1 FROM loans WHERE loan_number = ? AND id IS NOT ?`,
      [terms.loanNumber, ownId],
      409,
      `Loan number ${terms.loanNumber} is already used.`,
    );
  }
}

type NewLoan = Terms & {
  borrowerCompanyId: string | null;
  dealId: string | null;
  product: string;
  originalAmountCents: number;
  status: 'pending' | 'booked';
};

function insertLoan(
  context: { db: DatabaseSync; actor: { id: string }; now: string },
  loan: NewLoan,
) {
  const { db, actor, now } = context;
  const officerId = loan.officerId ?? actor.id;
  checkTerms(db, { ...loan, officerId }, null);
  const id = insertRow(db, 'loans', now, {
    ...termValues(loan),
    borrower_company_id: loan.borrowerCompanyId,
    deal_id: loan.dealId,
    product: loan.product,
    original_amount_cents: loan.originalAmountCents,
    status: loan.status,
    officer_id: officerId,
    created_by: actor.id,
  });
  seedFirstReview(db, loan.borrowerCompanyId, now);
  return reload(db, 'loans', 'loan', id, null);
}

export const loanCreate = defineCommand({
  schema: z.strictObject({
    ...termFields,
    borrowerCompanyId: optionalId,
    dealId: optionalId,
    product: vocabField(PRODUCTS),
    originalAmountCents: nonNegativeCents,
    status: openStatus,
    custom: customOnCreate,
  }),
  roles: WRITERS,
  handler: (context) => {
    const { db, input, now } = context;
    requireExisting(db, 'companies', input.borrowerCompanyId, 'Borrower company');
    requireExisting(db, 'deals', input.dealId, 'Deal');
    const created = insertLoan(context, input);
    return withCustomValues(db, created, 'loan', input.custom, now);
  },
});

type DealRow = {
  id: string;
  company_id: string;
  product: string;
  status: string;
  closed_amount_cents: number | null;
};

/** A won deal becomes a loan: the deal's company, product and closed amount are copied. */
export const loanBookFromDeal = defineCommand({
  schema: z.strictObject({
    ...termFields,
    dealId: idField,
    status: openStatus,
    custom: customOnCreate,
  }),
  roles: WRITERS,
  handler: (context) => {
    const { db, input } = context;
    const deal = requireRow<DealRow>(db, 'deals', input.dealId, 'Deal');
    if (deal.status !== 'won') {
      throw new AppError(409, 'Only a won deal can be booked as a loan.');
    }
    if (deal.closed_amount_cents === null) {
      throw new AppError(409, 'The deal has no closed amount to book.');
    }
    const created = insertLoan(context, {
      ...input,
      borrowerCompanyId: deal.company_id,
      product: deal.product,
      originalAmountCents: deal.closed_amount_cents,
    });
    return withCustomValues(db, created, 'loan', input.custom, context.now);
  },
});

/** Links the borrower company of a loan that has none. */
export const loanLinkBorrower = defineCommand({
  schema: z.strictObject({ id: idField, borrowerCompanyId: idField }),
  roles: WRITERS,
  currentVersion: versionOf('loans'),
  handler: ({ db, input, now }) => {
    const before = requireRow<LoanRow>(db, 'loans', input.id, 'Loan');
    if (before.borrower_company_id !== null) {
      throw new AppError(409, 'This loan already has a borrower company.');
    }
    requireExisting(db, 'companies', input.borrowerCompanyId, 'Borrower company');
    updateRow(db, 'loans', input.id, now, { borrower_company_id: input.borrowerCompanyId });
    seedFirstReview(db, input.borrowerCompanyId, now);
    return reload(db, 'loans', 'loan', input.id, before);
  },
});

function requireOpenLoan(db: DatabaseSync, id: string): LoanRow {
  const loan = requireRow<LoanRow>(db, 'loans', id, 'Loan');
  if (loan.status === 'paid_off' || loan.status === 'charged_off') {
    throw new AppError(409, 'This loan is closed and can no longer be changed.');
  }
  return loan;
}

export const loanUpdate = defineCommand({
  schema: z.strictObject({
    ...termFields,
    id: idField,
    product: vocabField(PRODUCTS),
    originalAmountCents: nonNegativeCents,
    status: openStatus,
  }),
  roles: WRITERS,
  currentVersion: versionOf('loans'),
  handler: ({ db, input, now }) => {
    const before = requireOpenLoan(db, input.id);
    checkTerms(db, input, input.id);
    updateRow(db, 'loans', input.id, now, {
      ...termValues(input),
      product: input.product,
      original_amount_cents: input.originalAmountCents,
      status: input.status,
      officer_id: input.officerId,
    });
    if (input.nextReviewOn !== before.next_review_on) {
      seedFirstReview(db, before.borrower_company_id, now);
    }
    return reload(db, 'loans', 'loan', input.id, before);
  },
});

export const loanUpdateBalance = defineCommand({
  schema: z.strictObject({
    id: idField,
    currentBalanceCents: nonNegativeCents,
    balanceAsOf: isoDate,
  }),
  roles: WRITERS,
  currentVersion: versionOf('loans'),
  handler: ({ db, input, now }) => {
    const before = requireOpenLoan(db, input.id);
    updateRow(db, 'loans', input.id, now, {
      current_balance_cents: input.currentBalanceCents,
      balance_as_of: input.balanceAsOf,
    });
    return reload(db, 'loans', 'loan', input.id, before);
  },
});

export const loanClose = defineCommand({
  schema: z.strictObject({
    id: idField,
    status: z.enum(['paid_off', 'charged_off']),
    closedOn: isoDate,
    renewalOutcome: z
      .enum(RENEWAL_OUTCOMES)
      .nullish()
      .transform((value) => value ?? null),
  }),
  roles: WRITERS,
  currentVersion: versionOf('loans'),
  handler: ({ db, input, now }) => {
    const before = requireOpenLoan(db, input.id);
    if (before.originated_on && input.closedOn < before.originated_on) {
      throw new AppError(400, 'The closing date cannot be before the origination date.');
    }
    updateRow(db, 'loans', input.id, now, {
      status: input.status,
      closed_on: input.closedOn,
      renewal_outcome: input.renewalOutcome,
    });
    return reload(db, 'loans', 'loan', input.id, before);
  },
});

export const loanGuarantorAdd = defineCommand({
  schema: z
    .strictObject({
      loanId: idField,
      contactId: optionalId,
      companyId: optionalId,
      guarantee: z.enum(['unlimited', 'limited']),
      limitCents: nonNegativeCents.nullish().transform((value) => value ?? null),
    })
    .superRefine((input, context) => {
      if ((input.contactId === null) === (input.companyId === null)) {
        context.addIssue({
          code: 'custom',
          message: 'Name exactly one guarantor: a contact or a company.',
        });
      }
      if ((input.guarantee === 'limited') !== (input.limitCents !== null)) {
        context.addIssue({
          code: 'custom',
          message: 'A limited guarantee needs a limit, and an unlimited one has none.',
        });
      }
    }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    requireRow<Row>(db, 'loans', input.loanId, 'Loan');
    requireExisting(db, 'contacts', input.contactId, 'Contact');
    requireExisting(db, 'companies', input.companyId, 'Company');
    const id = insertRow(db, 'loan_guarantors', now, {
      loan_id: input.loanId,
      contact_id: input.contactId,
      company_id: input.companyId,
      guarantee: input.guarantee,
      limit_cents: input.limitCents,
      created_by: actor.id,
    });
    return reload(db, 'loan_guarantors', 'loan_guarantor', id, null);
  },
});

export const loanGuarantorRemove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('loan_guarantors'),
  handler: ({ db, input }) => {
    const before = requireRow<Row>(db, 'loan_guarantors', input.id, 'Guarantor');
    db.prepare(`DELETE ${SIGHT_CHECKED} FROM loan_guarantors WHERE id = ?`).run(input.id);
    return outcome('loan_guarantor', input.id, before, null);
  },
});

/** B6: this module's commands, spread into the registry in index.ts. */
export const loanCommands: CommandRegistry = {
  'loan.create': loanCreate,
  'loan.update': loanUpdate,
  'loan.updateBalance': loanUpdateBalance,
  'loan.close': loanClose,
  'loan.bookFromDeal': loanBookFromDeal,
  'loan.linkBorrower': loanLinkBorrower,
  'loanGuarantor.add': loanGuarantorAdd,
  'loanGuarantor.remove': loanGuarantorRemove,
};

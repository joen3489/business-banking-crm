/**
 * The demo's deals, loans, memberships, tasks, calls, meetings and saved reports. A company is its
 * index in `SEED_COMPANIES`; a deal is its index in `SEED_DEALS`. Day offsets are from today:
 * negative is the past.
 */
import type { DemoUserKey } from './seed-data.ts';

type Banker = 'priya' | 'tom';

export type SeedDeal = {
  company: number;
  product: string;
  thousands: number;
  /** A stage key of the pipeline, or `won` or `lost` for a closed deal. */
  stage: string;
  closeInDays: number;
  owner: Banker;
  pipeline: 'commercial' | 'sba';
  referral: number | null;
  lostReason: string | null;
};

function deal(
  company: number,
  product: string,
  thousands: number,
  stage: string,
  closeInDays: number,
  owner: Banker,
  extra: { referral?: number; pipeline?: 'sba'; lostReason?: string } = {},
): SeedDeal {
  const { referral = null, pipeline = 'commercial', lostReason = null } = extra;
  return { company, product, thousands, stage, closeInDays, owner, pipeline, referral, lostReason };
}

/** Every stage of the commercial pipeline holds at least one deal; four are won and three lost. */
export const SEED_DEALS: readonly SeedDeal[] = [
  deal(5, 'line_of_credit', 150, 'lead', 60, 'priya'),
  deal(8, 'equipment', 220, 'lead', 75, 'priya'),
  deal(17, 'line_of_credit', 300, 'lead', 90, 'tom'),
  deal(19, 'term_loan', 180, 'lead', 80, 'tom'),
  deal(0, 'equipment', 275, 'discovery', 50, 'priya'),
  deal(9, 'term_loan', 400, 'discovery', 45, 'priya'),
  deal(14, 'term_loan', 650, 'discovery', 55, 'tom'),
  deal(21, 'line_of_credit', 200, 'discovery', 40, 'tom'),
  deal(1, 'equipment', 1200, 'application', 30, 'priya', { referral: 0 }),
  deal(10, 'commercial_real_estate', 2800, 'application', 35, 'priya', { referral: 4 }),
  deal(15, 'line_of_credit', 900, 'application', 25, 'tom', { referral: 3 }),
  deal(22, 'term_loan', 750, 'application', 20, 'tom'),
  deal(3, 'term_loan', 1500, 'underwriting', 14, 'priya', { referral: 2 }),
  deal(13, 'commercial_real_estate', 4200, 'underwriting', 21, 'tom', { referral: 1 }),
  deal(23, 'line_of_credit', 500, 'underwriting', -3, 'tom'),
  deal(4, 'equipment', 2100, 'approved', 10, 'priya', { referral: 0 }),
  deal(16, 'term_loan', 1100, 'approved', 7, 'tom'),
  deal(7, 'line_of_credit', 1800, 'approved', 12, 'priya'),
  deal(6, 'equipment', 850, 'closing', 3, 'priya'),
  deal(24, 'commercial_real_estate', 5600, 'closing', 5, 'tom', { referral: 5 }),
  deal(2, 'term_loan', 620, 'closing', -2, 'priya'),
  deal(11, 'sba_7a', 450, 'application', 40, 'priya', { pipeline: 'sba' }),
  deal(18, 'sba_504', 1300, 'underwriting', 50, 'tom', { pipeline: 'sba' }),
  deal(12, 'term_loan', 380, 'won', -25, 'priya'),
  deal(20, 'equipment', 520, 'won', -70, 'tom'),
  deal(3, 'equipment', 640, 'won', -120, 'priya', { referral: 2 }),
  deal(14, 'term_loan', 480, 'won', -45, 'tom', { referral: 3 }),
  deal(8, 'term_loan', 260, 'lost', -30, 'priya', { lostReason: 'chose_another_lender' }),
  deal(16, 'line_of_credit', 400, 'lost', -55, 'tom', { lostReason: 'withdrew' }),
  deal(21, 'equipment', 150, 'lost', -80, 'tom', { lostReason: 'no_response' }),
];

export type SeedLoan = {
  company: number;
  product: string;
  thousands: number;
  rateBps: number;
  originatedDaysAgo: number;
  maturesInDays: number;
  reviewInDays: number;
  officer: Banker;
};

function loan(
  company: number,
  product: string,
  thousands: number,
  rateBps: number,
  originatedDaysAgo: number,
  maturesInDays: number,
  reviewInDays: number,
  officer: Banker,
): SeedLoan {
  return {
    company,
    product,
    thousands,
    rateBps,
    originatedDaysAgo,
    maturesInDays,
    reviewInDays,
    officer,
  };
}

/** Eleven loans written directly; the four won deals are booked as loans too, for fifteen. */
export const SEED_LOANS: readonly SeedLoan[] = [
  loan(0, 'term_loan', 350, 725, 900, 28, -4, 'priya'),
  loan(1, 'equipment', 1800, 689, 700, 52, 12, 'priya'),
  loan(4, 'line_of_credit', 2500, 775, 400, 80, 30, 'priya'),
  loan(7, 'term_loan', 1400, 699, 1200, 118, 45, 'priya'),
  loan(10, 'commercial_real_estate', 3600, 650, 1500, 170, 60, 'priya'),
  loan(13, 'commercial_real_estate', 5100, 625, 2000, 260, 90, 'tom'),
  loan(15, 'equipment', 700, 710, 800, 410, -9, 'tom'),
  loan(17, 'term_loan', 560, 745, 600, 640, 21, 'tom'),
  loan(18, 'sba_7a', 950, 825, 500, 900, 120, 'tom'),
  loan(22, 'line_of_credit', 600, 790, 300, 1200, 150, 'tom'),
  loan(24, 'commercial_real_estate', 6200, 610, 1800, 1700, 180, 'tom'),
];

/** A demo loan's outstanding balance in cents: 85% of its original amount. The fake Tableau loan report uses the same figure. */
export function demoLoanBalanceCents(thousands: number): number {
  return Math.round(thousands * 100_000 * 0.85);
}

export type SeedTask = {
  owner: Banker;
  title: string;
  type: string;
  dueInDays: number;
  company: number;
  deal: number | null;
  done: boolean;
};

function task(
  owner: Banker,
  title: string,
  type: string,
  dueInDays: number,
  company: number,
  extra: { deal?: number; done?: boolean } = {},
): SeedTask {
  return { owner, title, type, dueInDays, company, deal: extra.deal ?? null, done: !!extra.done };
}

export const SEED_TASKS: readonly SeedTask[] = [
  task('priya', 'Call about the equipment quote', 'call', -6, 1, { deal: 8 }),
  task('priya', 'Request 2025 tax returns', 'document_request', -2, 3, { deal: 12 }),
  task('priya', 'Send the term sheet', 'email', 0, 4, { deal: 15 }),
  task('priya', 'Follow up on site visit', 'follow_up', 2, 6, { deal: 18 }),
  task('priya', 'Annual review', 'annual_review', 14, 0),
  task('priya', 'Check in after the booked loan', 'call', -20, 12, { done: true }),
  task('tom', 'Chase the appraisal', 'follow_up', -8, 13, { deal: 13 }),
  task('tom', 'Call about renewal timing', 'call', -1, 22),
  task('tom', 'Send revised proposal', 'email', 0, 24, { deal: 19 }),
  task('tom', 'Collect insurance certificate', 'document_request', 3, 15, { deal: 10 }),
  task('tom', 'Annual review', 'annual_review', 21, 18),
  task('tom', 'Lunch with the owner', 'other', 9, 23),
  task('tom', 'Confirm closing date', 'call', -12, 20, { done: true }),
];

export type SeedActivity = {
  owner: Banker;
  kind: 'call' | 'meeting' | 'note';
  daysAgo: number;
  subject: string;
  body: string;
  company: number;
  contact: 0 | 1;
  deal: number | null;
};

function activity(
  owner: Banker,
  kind: 'call' | 'meeting' | 'note',
  daysAgo: number,
  subject: string,
  body: string,
  company: number,
  deal: number | null = null,
): SeedActivity {
  return { owner, kind, daysAgo, subject, body, company, contact: 0, deal };
}

export const SEED_ACTIVITIES: readonly SeedActivity[] = [
  activity('priya', 'call', 1, 'Equipment quote questions', 'Walked through the rate sheet.', 1, 8),
  activity('priya', 'meeting', 3, 'Shop tour', 'Toured the floor; two new machines planned.', 1, 8),
  activity('priya', 'note', 4, 'Seasonal cash flow', 'Busiest quarter is the fall.', 0),
  activity('priya', 'call', 6, 'Tax return follow-up', 'Returns coming from their CPA.', 3, 12),
  activity('priya', 'meeting', 9, 'Fleet review', 'Reviewed the truck replacement plan.', 4, 15),
  activity(
    'priya',
    'note',
    11,
    'Referral from broker',
    'Voss Commercial sent this one over.',
    4,
    15,
  ),
  activity('priya', 'call', 14, 'Intro call', 'Interested in a working capital line.', 5, 0),
  activity('priya', 'meeting', 17, 'Lunch meeting', 'Met the owner and the CFO.', 7, 17),
  activity('priya', 'call', 20, 'Closing checklist', 'Walked through the closing steps.', 6, 18),
  activity('priya', 'note', 24, 'Booked loan', 'Funds disbursed; thank-you note sent.', 12, 23),
  activity('priya', 'meeting', 28, 'Building walk-through', 'Appraiser meets us on site.', 10, 9),
  activity(
    'priya',
    'call',
    33,
    'Lost to a competitor',
    'Owner took a lower fixed rate elsewhere.',
    8,
    27,
  ),
  activity('priya', 'note', 40, 'Anniversary', 'Ten years as a member.', 2),
  activity('tom', 'call', 1, 'Appraisal status', 'Appraiser promised a report this week.', 13, 13),
  activity('tom', 'meeting', 2, 'Board presentation', 'Presented the facility terms.', 13, 13),
  activity('tom', 'note', 5, 'Renewal timing', 'Wants to renew before the maturity date.', 22),
  activity('tom', 'call', 7, 'Proposal feedback', 'Asked for a longer amortization.', 24, 19),
  activity('tom', 'meeting', 10, 'Warehouse visit', 'Saw the expansion site.', 24, 19),
  activity(
    'tom',
    'call',
    13,
    'Insurance question',
    'Needs a certificate naming the credit union.',
    15,
    10,
  ),
  activity('tom', 'note', 16, 'Solar incentive', 'Installer expects a busy spring.', 16, 16),
  activity('tom', 'call', 19, 'Voicemail', 'Left a message about the line renewal.', 21, 7),
  activity(
    'tom',
    'meeting',
    22,
    'Coffee with the owner',
    'Talked about a second location.',
    18,
    22,
  ),
  activity('tom', 'note', 30, 'Won deal', 'Equipment financing closed on schedule.', 20, 24),
  activity('tom', 'call', 36, 'Withdrew', 'Owner decided to wait a year.', 16, 28),
  activity('tom', 'note', 42, 'No response', 'Three attempts; closing the opportunity.', 21, 29),
];

export type SeedReport = { name: string; owner: DemoUserKey; definition: Record<string, unknown> };

export const SEED_REPORTS: readonly SeedReport[] = [
  {
    name: 'Open deals by expected close',
    owner: 'marcus',
    definition: {
      schemaVersion: 1,
      object: 'deals',
      columns: ['name', 'company', 'stage', 'amount', 'expected_close', 'owner'],
      filters: [{ field: 'status', op: 'eq', value: 'open' }],
      sort: { field: 'expected_close', direction: 'asc' },
      limit: 200,
    },
  },
  {
    name: 'Loans maturing soonest',
    owner: 'lena',
    definition: {
      schemaVersion: 1,
      object: 'loans',
      columns: ['loan_number', 'borrower', 'product', 'balance', 'maturity', 'owner'],
      filters: [{ field: 'status', op: 'eq', value: 'booked' }],
      sort: { field: 'maturity', direction: 'asc' },
      limit: 200,
    },
  },
];

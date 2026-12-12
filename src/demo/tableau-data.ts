/**
 * The demo's two fictional Tableau reports. Member and loan numbers are the demo companies' own;
 * the columns the CRM must not keep (a balance history, deposit account numbers, tax IDs) are
 * here on purpose, so the demo shows them being dropped. Every number is made up.
 */
import { SEED_COMPANIES } from './seed-data.ts';
import { SEED_LOANS, demoLoanBalanceCents } from './seed-data-work.ts';
import { addDaysIso } from './tableau-dates.ts';

export const DEMO_TABLEAU_URL = 'https://tableau.demo.test';
export const DEMO_TABLEAU_TOKEN = { name: 'crm-demo', secret: 'demo-secret' };

export type DemoView = { id: string; name: string; workbook: string; path: string };

export const DEMO_VIEWS: readonly DemoView[] = [
  {
    id: 'view-commercial-book',
    name: 'Commercial book of business',
    workbook: 'Relationship management',
    path: 'Relationshipmanagement/Commercialbookofbusiness',
  },
  {
    id: 'view-loan-portfolio',
    name: 'Loan portfolio',
    workbook: 'Credit portfolio',
    path: 'Creditportfolio/Loanportfolio',
  },
  {
    id: 'view-branch-scorecard',
    name: 'Branch scorecard',
    workbook: 'Branch performance',
    path: 'Branchperformance/Branchscorecard',
  },
];

const PRIYA = 'priya.nair@cu-demo.test';
const TOM = 'tom.reyes@cu-demo.test';
const TIERS = ['Platinum', 'Gold', 'Gold', 'Silver', 'Platinum', 'Silver', 'Gold'];
const BOOK_HEADER = [
  'Member Number',
  'RM Email',
  'Relationship Tier',
  'Total Deposits',
  'Total Loans',
  'Deposit Accounts',
  'Last Review Date',
  'Branch',
  'Balance History 12M',
  'Deposit Account Number',
];

/**
 * Members M-1001 to M-1014 with their relationship managers. Cobalt Ridge Machining (M-1002) is
 * managed by Tom in Tableau while Priya works its open deal: the drift report's example. M-1015 is
 * a made-up member the CRM does not have, and M-1004's manager is a person with no CRM user.
 */
function bookRows(today: string): string[][] {
  const alvarez = 'j.alvarez@cu-demo.test';
  const managers = [PRIYA, TOM, PRIYA, alvarez, ...Array<string>(9).fill(PRIYA), TOM, TOM];
  return managers.map((manager, index) => {
    const deposits = 180_000 + index * 137_500;
    return [
      `M-${1001 + index}`,
      manager,
      TIERS[index % TIERS.length] ?? 'Silver',
      `$${deposits.toLocaleString('en-US')}`,
      `$${(deposits * 2.4).toLocaleString('en-US', { maximumFractionDigits: 0 })}`,
      String(2 + (index % 4)),
      addDaysIso(today, -(20 + index * 9)),
      index % 2 === 0 ? 'Main Street' : 'Riverside',
      `${deposits - 9000};${deposits - 4000};${deposits}`,
      `44100${29900 + index}`,
    ];
  });
}

const LOAN_HEADER = [
  'Loan Number',
  'Borrower Tax ID',
  'RM Name',
  'Outstanding Balance',
  'Risk Rating',
  'Maturity Date',
];

/** The two loans the demo deliberately lets Tableau disagree on: a paid-down balance and a later maturity. */
export const DEMO_PAID_DOWN_LOAN = { index: 2, paidDownCents: 12_000_000 };
export const DEMO_LATER_MATURITY_LOAN = { index: 4, laterByDays: 210 };

/**
 * The directly written demo loans, DL-1001 on, as Tableau lists them: the CRM's own balance,
 * maturity and the manager who owns the borrower, except for the two mismatches above.
 */
function loanRows(today: string): string[][] {
  return SEED_LOANS.map((loan, index) => {
    const paidDown = index === DEMO_PAID_DOWN_LOAN.index ? DEMO_PAID_DOWN_LOAN.paidDownCents : 0;
    const later =
      index === DEMO_LATER_MATURITY_LOAN.index ? DEMO_LATER_MATURITY_LOAN.laterByDays : 0;
    const owner = SEED_COMPANIES[loan.company]?.owner;
    const balance = (demoLoanBalanceCents(loan.thousands) - paidDown) / 100;
    return [
      `DL-${1001 + index}`,
      `82-10${String(40000 + index * 17).padStart(5, '0')}`,
      owner === 'tom' ? 'Tom Reyes' : 'Priya Nair',
      `$${balance.toLocaleString('en-US')}.00`,
      String(2 + (index % 4)),
      addDaysIso(today, loan.maturesInDays + later),
    ];
  });
}

export function demoTable(viewId: string, today: string): string[][] | null {
  if (viewId === 'view-commercial-book') {
    return [BOOK_HEADER, ...bookRows(today)];
  }
  if (viewId === 'view-loan-portfolio') {
    return [LOAN_HEADER, ...loanRows(today)];
  }
  return viewId === 'view-branch-scorecard'
    ? [
        ['Branch', 'Members'],
        ['Main Street', '412'],
        ['Riverside', '388'],
      ]
    : null;
}

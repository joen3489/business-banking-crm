import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { tip } from './tip.ts';

type Entry = { word: string; text: string };

/**
 * Every word the CRM explains, defined once. Each line matches the code that computes the figure;
 * docs/glossary.md prints the same list, and a test keeps the two in step.
 */
export const GLOSSARY = {
  weighted: {
    word: 'Weighted',
    text: "Each open deal's amount times its stage's chance to close, added up. A rough guide to what will close.",
  },
  amount: {
    word: 'Amount',
    text: 'What the member asked to borrow on this deal. Closed amount is what was approved and accepted when it was won.',
  },
  closedAmount: {
    word: 'Closed amount',
    text: 'What was approved and accepted when the deal was won. Amount is what was asked for.',
  },
  expectedClose: {
    word: 'Expected close',
    text: 'Your best estimate of when the deal will close. It decides which forecast period the deal counts in.',
  },
  dealOwner: {
    word: 'Owner',
    text: 'The banker who works the deal. A manager can reassign it, and a manager can reopen it once it is won or lost.',
  },
  lostReason: {
    word: 'Lost reason',
    text: "Record the member's outcome, such as chose another lender or project cancelled. Never a credit decision: those stay in the loan system.",
  },
  stageChance: {
    word: 'Stage chance',
    text: "The deal's chance to close, set for each stage under Settings, Pipelines. Moving the deal changes it.",
  },
  daysInStage: { word: 'Days in stage', text: 'Days since the deal entered its current stage.' },
  stuck: {
    word: 'Stuck',
    text: 'An open deal with no activity for 21 days or more, more than 30 days in one stage, no next step, or an expected close date that has passed. A stage can set its own number of days under Settings, Pipelines; a deal younger than that is never stuck.',
  },
  closingSoon: {
    word: 'Closing soon',
    text: 'Open deals expected to close in the next 14 days that are not stuck.',
  },
  lastTouch: {
    word: 'Last touch',
    text: 'When the most recent call, meeting, note or email on this deal happened; a meeting still to come does not count.',
  },
  limitStatus: {
    word: 'Limit status',
    text: 'Where a concentration limit is set: Over limit when the booked balance is above it; Over limit with pipeline when booked balance and open lending pipeline together are above it; Near limit when the booked balance is 80% of it or more.',
  },
  openDeals: {
    word: 'Open deals',
    text: 'Deals not yet won or lost. The figure under the count is their amounts added up.',
  },
  openPipeline: {
    word: 'Open pipeline',
    text: 'The amounts of open deals you can see, added up.',
  },
  relationshipTotal: {
    word: 'Relationship total',
    text: 'Deposits plus the balances of booked loans you can see.',
  },
  deposits: {
    word: 'Deposits',
    text: 'The Tableau column marked as deposits, as of the last sync. The core system is the record of truth.',
  },
  booked: {
    word: 'Booked',
    text: 'The closed amount of deals won in the period, against the goal your manager set under Goals.',
  },
  wonThisMonth: {
    word: 'Won this month',
    text: "Deals marked won with a close date this month. Dollars are the closed amount, else the deal's amount.",
  },
  lostThisMonth: {
    word: 'Lost this month',
    text: "Deals marked lost with a close date this month. The reason records the member's outcome, never a credit decision.",
  },
  overdueTasks: { word: 'Overdue tasks', text: 'Open tasks with a due date before today.' },
  dueToday: { word: 'Due today', text: 'Open tasks due today.' },
  callsThisWeek: {
    word: 'Calls this week',
    text: 'Calls logged since Monday. With a goal set, the weekly pace is the goal spread evenly over its weeks.',
  },
  meetingsThisWeek: {
    word: 'Meetings this week',
    text: 'Meetings logged since Monday. With a goal set, the weekly pace is the goal spread evenly over its weeks.',
  },
  quarterGoal: {
    word: 'Goal',
    text: "The team's booked goal for the quarter, set by a manager under Goals.",
  },
  closedThisQuarter: {
    word: 'Closed this quarter',
    text: 'The closed amount of deals won this quarter.',
  },
  closed: {
    word: 'Closed',
    text: 'The closed amount of deals won in the chosen period.',
  },
  keyDate: {
    word: 'Key date',
    text: 'A date that needs action: a loan maturity, a loan annual review or a membership anniversary.',
  },
  responsible: {
    word: 'Responsible',
    text: "The loan's officer, or for an anniversary the owner of the member's company or contact.",
  },
  maturity: {
    word: 'Maturity',
    text: 'The date the loan comes due. Key dates lists it so the renewal starts in time.',
  },
  annualReview: {
    word: 'Annual review',
    text: "The date the loan's yearly review is due, as entered on the loan.",
  },
  outstanding: {
    word: 'Outstanding',
    text: 'The current balance where one has been entered; otherwise the original amount.',
  },
  originalAmount: { word: 'Original amount', text: 'The amount the loan was booked for.' },
  referralLoans: {
    word: 'Loan original amount',
    text: 'The original amount of loans booked on deals this source referred. Pending loans do not count.',
  },
  guarantor: {
    word: 'Guarantor',
    text: 'A person or company that promises to repay the loan if the borrower does not. A limited guarantee has a cap.',
  },
  member: {
    word: 'Member',
    text: 'Member: has an open membership. Former member: every membership closed. Prospect: no membership yet.',
  },
  tier: {
    word: 'Tier',
    text: 'The relationship tier from the Tableau book of business, as of the last sync.',
  },
  ownership: { word: 'Ownership', text: 'Percent of the business this person owns, if known.' },
  referralSource: {
    word: 'Referral source',
    text: 'Who sent the business: a CPA, attorney, broker, existing member, employee and so on. Set on the deal.',
  },
  sequence: {
    word: 'Sequence',
    text: 'A short series of emails sent from your own mailbox, one step at a time, to contacts you enroll. A reply can stop it.',
  },
  prospectList: {
    word: 'Prospect list',
    text: 'A named list of companies, contacts or referral sources you are trying to reach, each with a status and a next follow-up.',
  },
  daysSinceContact: { word: 'Days', text: 'Days since the last contact.' },
  loanWall: {
    word: 'Special Assets (walled team)',
    text: "A walled team's deals, loans, tasks and notes stay hidden from other teams. You may see that another team works a company, never the details.",
  },
  commit: { word: 'Commit', text: 'Deals you expect to close in the period.' },
  bestCase: { word: 'Best case', text: 'Deals that could close in the period if things go well.' },
  pipeline: {
    word: 'Pipeline',
    text: 'Other open deals expected to close in the period, not yet commit or best case.',
  },
  omitted: { word: 'Omitted', text: 'Left out of the forecast, such as long shots.' },
  coverage: {
    word: 'Coverage',
    text: 'Open deals (commit, best case and pipeline) divided by the part of the goal still to win. 2.0x means twice what is needed.',
  },
} as const satisfies Record<string, Entry>;

export type Term = keyof typeof GLOSSARY;

/** "Word: definition", the form a line under a table uses. */
function line(term: Term): string {
  const entry: Entry = GLOSSARY[term];
  return `${entry.word}: ${entry.text}`;
}

/** The forecast words as one-line strings, kept for pages that print them as text. */
export const TERMS = {
  weighted: line('weighted'),
  coverage: line('coverage'),
  commit: line('commit'),
  bestCase: line('bestCase'),
  pipeline: line('pipeline'),
  omitted: line('omitted'),
} as const;

/** Stat tile labels that explain themselves with a tip, wherever `statTiles` draws them. */
const TILE_TERMS: Record<string, Term> = {
  'Open deals': 'openDeals',
  'Weighted pipeline': 'weighted',
  Weighted: 'weighted',
  'Won this month': 'wonThisMonth',
  'Lost this month': 'lostThisMonth',
  'Overdue tasks': 'overdueTasks',
  'Due today': 'dueToday',
  'Calls this week': 'callsThisWeek',
  'Meetings this week': 'meetingsThisWeek',
  'Booked this month': 'booked',
  'Booked this quarter': 'booked',
  'Closed this quarter': 'closedThisQuarter',
  Closed: 'closed',
  Goal: 'quarterGoal',
  Commit: 'commit',
  Pipeline: 'pipeline',
  'Stuck deals': 'stuck',
  Outstanding: 'outstanding',
  'Original amount': 'originalAmount',
};

/** Table headings that explain themselves with a tip, wherever `table` draws them. */
const HEADER_TERMS: Record<string, Term> = {
  Weighted: 'weighted',
  'Weighted amount': 'weighted',
  Probability: 'stageChance',
  'Stage chance': 'stageChance',
  'Days in stage': 'daysInStage',
  'Last touch': 'lastTouch',
  Flag: 'stuck',
  'Limit status': 'limitStatus',
  'Open deals': 'openDeals',
  'Relationship total': 'relationshipTotal',
  Lifecycle: 'member',
  Ownership: 'ownership',
  Responsible: 'responsible',
  Maturity: 'maturity',
  'Loan original amount': 'referralLoans',
  Days: 'daysSinceContact',
  Commit: 'commit',
  'Best case': 'bestCase',
  Omitted: 'omitted',
  Coverage: 'coverage',
};

/** The definition for a stat tile's label, if the glossary has one. */
export function tileDefinition(label: string): string | undefined {
  const term = TILE_TERMS[label];
  return term ? GLOSSARY[term].text : undefined;
}

/** The definition for a table heading, if the glossary has one. */
export function headerDefinition(heading: string): string | undefined {
  const term = HEADER_TERMS[heading];
  return term ? GLOSSARY[term].text : undefined;
}

/** The word with its definition in a tip: on hover, keyboard focus and tap. */
export function termLabel(term: Term, label: string): SafeHtml {
  return tip(label, GLOSSARY[term].text);
}

/** The explanations as short lines under a table or a form. */
export function glossary(terms: readonly Term[]): SafeHtml {
  return html`<ul class="glossary muted">
    ${terms.map((term) => html`<li>${line(term)}</li>`)}
  </ul>`;
}

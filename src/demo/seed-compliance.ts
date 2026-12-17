/**
 * Demo data for Do not email, competing lenders, call report templates and loan ticklers, made
 * through the real commands. Every name is fictional.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';

type Ids = { id: string };

function exec(
  db: DatabaseSync,
  actor: Actor,
  command: string,
  input: Record<string, unknown>,
  expectedVersion?: number,
) {
  return runCommand(db, actor, {
    command,
    idempotencyKey: randomUUID(),
    input,
    expectedVersion,
  }) as Ids;
}

/** The lender the demo's "Chose another lender" deals went to. */
export const DEMO_LOST_TO = 'regional_bank_a';

/** A demo deal's lost reason, naming the demo lender when the member chose another lender. */
export function demoLoss(lostReason: string | null | undefined): {
  lostReason: string | null | undefined;
  lostCompetitor: string | null;
} {
  const lostCompetitor = lostReason === 'chose_another_lender' ? DEMO_LOST_TO : null;
  return { lostReason, lostCompetitor };
}

/** Two fictional lenders on the admin list "Competing lenders", before any deal is lost to one. */
export function seedCompetitors(db: DatabaseSync, admin: Actor): void {
  for (const label of ['Regional Bank A', 'Community Bank B']) {
    exec(db, admin, 'choice.add', { list: 'competitor', label });
  }
}

const TEMPLATES = [
  {
    name: 'Prospect discovery',
    callType: 'prospect',
    body: 'Business overview:\n\nBanking today:\n\nNeeds:\n\nNext step:\n',
  },
  {
    name: 'Annual review call',
    callType: 'review',
    body: 'Business update since last review:\n\nFinancial statements received:\n\nCovenants and ticklers:\n\nNew needs or products:\n\nNext step:\n',
  },
  {
    name: 'Site visit',
    callType: null,
    body: 'Who we met:\n\nWhat we saw:\n\nCollateral and condition:\n\nConcerns:\n\nNext step:\n',
  },
];

/** The shared call report templates a manager would set up. */
export function seedCallTemplates(db: DatabaseSync, manager: Actor): void {
  for (const template of TEMPLATES) {
    exec(db, manager, 'callTemplate.create', template);
  }
}

/** One person asked not to be emailed: the practice manager at Larkspur Dental Group. */
export function seedDoNotEmail(db: DatabaseSync, banker: Actor, contactId: string): void {
  const row = db.prepare('SELECT version FROM contacts WHERE id = ?').get(contactId) as {
    version: number;
  };
  const note = 'Asked on a call to get no more email; phone is fine.';
  exec(db, banker, 'contact.setDoNotEmail', { id: contactId, note }, row.version);
}

/** A review call logged with the Annual review template, so the activity report shows a review. */
export function seedReviewCall(
  db: DatabaseSync,
  banker: Actor,
  target: { companyId: string; contactId: string | null },
  occurredAt: string,
): void {
  exec(db, banker, 'activity.log', {
    kind: 'call',
    occurredAt,
    subject: 'Annual review call',
    body: TEMPLATES[1]!.body.replace(
      'Business update since last review:\n',
      'Business update since last review:\nSales up on two new contracts.\n',
    ),
    callType: 'review',
    direction: 'outbound',
    callOutcome: 'connected',
    durationMinutes: 25,
    companyId: target.companyId,
    contactId: target.contactId,
  });
}

type Tickler = { kind: string; frequency: string; dueInDays: number; note: string | null };

const TICKLERS: readonly Tickler[] = [
  {
    kind: 'annual_financials',
    frequency: 'annual',
    dueInDays: 21,
    note: 'CPA-reviewed statements',
  },
  { kind: 'insurance', frequency: 'annual', dueInDays: -4, note: 'Property and liability' },
  { kind: 'borrowing_base', frequency: 'monthly', dueInDays: 9, note: null },
  {
    kind: 'tax_returns',
    frequency: 'annual',
    dueInDays: 75,
    note: 'Business and guarantor returns',
  },
];

/** A few ticklers on demo loans: one overdue, the rest coming due. */
export function seedTicklers(
  db: DatabaseSync,
  banker: Actor,
  loanIds: readonly string[],
  addDays: (days: number) => string,
): void {
  TICKLERS.forEach((tickler, index) => {
    const loanId = loanIds[index % Math.max(loanIds.length, 1)];
    if (!loanId) {
      return;
    }
    exec(db, banker, 'loanTickler.add', {
      loanId,
      kind: tickler.kind,
      frequency: tickler.frequency,
      nextDueOn: addDays(tickler.dueInDays),
      note: tickler.note,
    });
  });
}

type People = { banker: Actor; manager: Actor };
type DemoIds = { companies: string[]; contacts: string[][]; loans: string[] };

/** Everything above that runs after the demo's records exist. */
export function seedCompliance(
  db: DatabaseSync,
  people: People,
  today: string,
  seed: DemoIds,
): void {
  const addDays = (days: number): string => {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  seedCallTemplates(db, people.manager);
  seedDoNotEmail(db, people.banker, seed.contacts[2]![1]!);
  seedReviewCall(
    db,
    people.banker,
    { companyId: seed.companies[0]!, contactId: seed.contacts[0]?.[0] ?? null },
    `${addDays(-2)}T16:00`,
  );
  // DL-1002 stays without ticklers: the loan record walk-through adds its own there.
  const tickled = [seed.loans[0], ...seed.loans.slice(2, 5)].filter(Boolean) as string[];
  seedTicklers(db, people.banker, tickled, addDays);
}

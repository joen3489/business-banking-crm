/**
 * Guarantors for the total exposure panel: the owner of Cobalt (company 1) personally guarantees
 * Cobalt's loan and the loan of company 4, so each shows the other as sharing a guarantor; Amberlight
 * (company 10, Cobalt's affiliate) gives a limited guaranty on the loan of company 7. An admin sets a
 * commercial real estate limit of $13,000,000. All fictional.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import type { DemoSeed } from './seed.ts';

type Ids = { id: string };

function firstLoanOf(db: DatabaseSync, companyId: string | undefined): string {
  const row = db
    .prepare(
      `SELECT id FROM loans WHERE borrower_company_id = ? AND status = 'booked'
       ORDER BY loan_number LIMIT 1`,
    )
    .get(companyId ?? '') as Ids | undefined;
  if (!row) {
    throw new Error('The demo exposure guarantors need the seeded loans first.');
  }
  return row.id;
}

export function seedExposure(db: DatabaseSync, banker: Actor, admin: Actor, seed: DemoSeed): void {
  const add = (input: Record<string, unknown>) =>
    runCommand(db, banker, {
      command: 'loanGuarantor.add',
      idempotencyKey: randomUUID(),
      input,
    });
  const owner = seed.contacts[1]?.[0];
  for (const company of [1, 4]) {
    add({
      loanId: firstLoanOf(db, seed.companies[company]),
      contactId: owner,
      guarantee: 'unlimited',
    });
  }
  add({
    loanId: firstLoanOf(db, seed.companies[7]),
    companyId: seed.companies[10],
    guarantee: 'limited',
    limitCents: 50_000_000,
  });
  // A board limit on commercial real estate the demo book sits close to, so the report shows a flag.
  runCommand(db, admin, {
    command: 'concentrationLimit.set',
    idempotencyKey: randomUUID(),
    input: { dimension: 'family', groupKey: 'commercial_real_estate', limitCents: 1_300_000_000 },
  });
}

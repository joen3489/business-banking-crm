import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { run } from './helpers.ts';
import { addDealFor } from './sight-harness.ts';
import type { World } from './sight-world.ts';

const LONG_AGO = '2020-01-01';

function laterStage(db: DatabaseSync, dealId: string): string {
  const row = db
    .prepare(
      `SELECT s.id FROM pipeline_stages s JOIN deals d ON d.pipeline_id = s.pipeline_id
       WHERE d.id = ? AND s.id <> d.stage_id AND s.archived = 0 AND s.kind = 'open'
       ORDER BY s.position LIMIT 1`,
    )
    .get(dealId) as { id: string };
  return row.id;
}

/** A deal moved, renamed and re-priced, with a loan on it and its balance changed. */
function dealWorks(world: World, banker: Actor, label: string): string {
  const { db, companyId } = world;
  const dealId = addDealFor(db, companyId, banker, `${label} extra deal`);
  db.prepare('UPDATE deals SET amount_cents = 77700000 WHERE id = ?').run(dealId);
  run(db, banker, 'deal.move', { id: dealId, stageId: laterStage(db, dealId) }, 1);
  const rename = { id: dealId, name: `${label} renamed deal`, product: 'term_loan' };
  run(db, banker, 'deal.update', { ...rename, amountCents: 88800000 }, 2);
  const loan = run(db, banker, 'loan.create', {
    borrowerCompanyId: companyId,
    dealId,
    product: 'term_loan',
    originalAmountCents: 4_200_000,
    loanNumber: `${label}-LOAN-9`,
    status: 'booked',
  });
  const balance = { id: loan.id, currentBalanceCents: 4_100_000, balanceAsOf: '2026-12-01' };
  run(db, banker, 'loan.updateBalance', balance, 1);
  return dealId;
}

/** Notes, calls, tasks, lists, folders, custom values, vendor orders and a sequence on that deal. */
function surroundingWorks(world: World, banker: Actor, label: string, dealId: string): void {
  const { db, companyId, contactId, fieldId, templateId, vendor } = world;
  const note = { companyId, contactId, dealId };
  run(db, banker, 'activity.log', { kind: 'call', subject: `${label} call`, ...note });
  run(db, banker, 'activity.log', { kind: 'note', subject: `${label} second note`, contactId });
  run(db, banker, 'task.create', {
    title: `${label} later task`,
    dealId,
    companyId,
    dueOn: LONG_AGO,
  });
  const list = run(db, banker, 'prospectList.create', { name: `${label} second list` });
  run(db, banker, 'prospectEntry.add', { listId: list.id, companyIds: [companyId] });
  run(db, banker, 'recordFolder.link', {
    object: 'deal',
    recordId: dealId,
    driveId: `drive-${label}-2`,
    itemId: `item-${label}-2`,
    name: `${label} second folder`,
    webUrl: `https://example.sharepoint.com/${label}-2`,
  });
  const values = [{ fieldId, value: `${label} more custom` }];
  run(db, banker, 'customValue.setMany', { object: 'deal', recordId: dealId, values });
  run(db, banker, 'dealVendor.add', {
    dealId,
    vendorId: vendor.vendorId,
    category: 'environmental',
    orderedOn: '2026-10-02',
    feeCents: 12_300,
  });
  const sequence = run(db, banker, 'sequence.create', {
    name: `${label} personal touch`,
    scope: 'personal',
  });
  const step = { sequenceId: sequence.id, templateId, delayBusinessDays: 0 };
  run(db, banker, 'sequenceStep.add', step);
}

/** A team works: every kind of change a banker makes, through the real commands. */
export function teamWorks(world: World, banker: Actor, label: string): void {
  const dealId = dealWorks(world, banker, label);
  surroundingWorks(world, banker, label, dealId);
  run(world.db, banker, 'deal.win', { id: dealId, closedAmountCents: 9_900_000 }, 3);
}

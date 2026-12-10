import type { DatabaseSync } from 'node:sqlite';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { BANKER, MANAGER, run } from './helpers.ts';

export function makeVendor(db: DatabaseSync, name = 'Acme Appraisals', status = 'approved') {
  const companyId = addCompany(db, name);
  const vendor = run(db, MANAGER, 'vendor.create', {
    companyId,
    categories: ['appraiser', 'environmental'],
    status,
  });
  return { companyId, vendorId: vendor.id };
}

export function makeDeal(db: DatabaseSync, owner = BANKER) {
  return run(db, owner, 'deal.create', {
    companyId: addCompany(db, `Borrower ${Math.random()}`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name: 'Deal',
    requestedAmountCents: 100_000,
  }).id;
}

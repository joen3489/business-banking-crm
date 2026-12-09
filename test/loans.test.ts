import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ADMIN,
  ANALYST,
  BANKER,
  MANAGER,
  OTHER_BANKER,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';
import { addCompany, addContact, addDeal } from './loan-fixtures.ts';

function newLoan(overrides: Record<string, unknown> = {}) {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Acme Fabrication');
  const input = {
    borrowerCompanyId: companyId,
    product: 'term_loan',
    originalAmountCents: 50_000_000,
    loanNumber: 'L-1001',
    rateBasisPoints: 650,
    rateType: 'fixed',
    paymentFrequency: 'monthly',
    originatedOn: '2026-01-15',
    maturityOn: '2031-01-15',
    status: 'booked',
    ...overrides,
  };
  return { db, companyId, input };
}

const loanRow = (db: ReturnType<typeof freshDatabase>, id: string) =>
  db.prepare('SELECT * FROM loans WHERE id = ?').get(id) as Record<string, unknown>;

test('loan.create stores the loan, defaults the officer to the actor and refuses analysts', () => {
  const { db, input } = newLoan();
  assert.equal(
    statusOf(() => run(db, ANALYST, 'loan.create', input)),
    403,
  );
  const created = run(db, BANKER, 'loan.create', input);
  const row = loanRow(db, created.id);
  assert.equal(row.officer_id, BANKER.id);
  assert.equal(row.rate_bps, 650);
  assert.equal(row.created_by, BANKER.id);
});

test('loan.create refuses bad links, duplicate numbers, a maturity before origination, bad vocab', () => {
  const { db, input } = newLoan();
  run(db, BANKER, 'loan.create', input);
  const refusals: [Record<string, unknown>, number][] = [
    [{ borrowerCompanyId: 'nope' }, 400],
    [{ dealId: 'nope', loanNumber: 'L-2' }, 400],
    [{ loanNumber: 'L-1001' }, 409],
    [{ loanNumber: 'L-3', maturityOn: '2025-01-01' }, 400],
    [{ loanNumber: 'L-4', product: 'mortgage' }, 400],
    [{ loanNumber: 'L-5', paymentFrequency: 'daily' }, 400],
    [{ loanNumber: 'L-6', status: 'paid_off' }, 400],
    [{ loanNumber: 'L-7', officerId: 'nobody' }, 400],
  ];
  for (const [change, status] of refusals) {
    assert.equal(
      statusOf(() => run(db, BANKER, 'loan.create', { ...input, ...change })),
      status,
    );
  }
});

test('loan.update is versioned and keeps the loan number unique', () => {
  const { db, input } = newLoan();
  const first = run(db, BANKER, 'loan.create', input);
  run(db, BANKER, 'loan.create', { ...input, loanNumber: 'L-1002' });
  const rest: Record<string, unknown> = { ...input };
  delete rest.borrowerCompanyId;
  const change = { ...rest, id: first.id, rateBasisPoints: 700 };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'loan.update', change, 1)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.update', change)),
    400,
  );
  const updated = run(db, MANAGER, 'loan.update', change, 1);
  assert.equal(updated.version, 2);
  assert.equal(loanRow(db, first.id).rate_bps, 700);
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.update', change, 1)),
    409,
  );
  const clash = { ...change, loanNumber: 'L-1002' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.update', clash, 2)),
    409,
  );
});

test('loan.updateBalance records the balance and its date, versioned', () => {
  const { db, input } = newLoan();
  const created = run(db, BANKER, 'loan.create', input);
  const balance = { id: created.id, currentBalanceCents: 48_000_000, balanceAsOf: '2026-12-01' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'loan.updateBalance', balance, 1)),
    403,
  );
  const updated = run(db, BANKER, 'loan.updateBalance', balance, 1);
  assert.equal(updated.version, 2);
  assert.equal(loanRow(db, created.id).current_balance_cents, 48_000_000);
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.updateBalance', balance, 1)),
    409,
  );
  const bad = { ...balance, currentBalanceCents: -1 };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.updateBalance', bad, 2)),
    400,
  );
});

test('loan.close sets the outcome and date; a closed loan accepts no more changes', () => {
  const { db, input } = newLoan();
  const created = run(db, BANKER, 'loan.create', input);
  const close = { id: created.id, status: 'paid_off', closedOn: '2026-11-30' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'loan.close', close, 1)),
    403,
  );
  const notAnOutcome = { ...close, status: 'booked' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.close', notAnOutcome, 1)),
    400,
  );
  const tooEarly = { ...close, closedOn: '2025-01-01' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.close', tooEarly, 1)),
    400,
  );
  const closed = run(db, BANKER, 'loan.close', close, 1);
  assert.equal(loanRow(db, created.id).closed_on, '2026-11-30');
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.close', close, closed.version)),
    409,
  );
  const balance = { id: created.id, currentBalanceCents: 0, balanceAsOf: '2026-12-01' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.updateBalance', balance, closed.version)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.close', { ...close, id: 'missing' }, 1)),
    404,
  );
});

test('loan.bookFromDeal copies the won deal and refuses anything else', () => {
  const { db, companyId } = newLoan();
  const won = addDeal(db, companyId, true);
  const open = addDeal(db, companyId, false);
  const terms = { status: 'booked', loanNumber: 'L-9', maturityOn: '2030-01-01' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'loan.bookFromDeal', { ...terms, dealId: won })),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.bookFromDeal', { ...terms, dealId: open })),
    409,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.bookFromDeal', { ...terms, dealId: 'x' })),
    404,
  );
  const booked = run(db, BANKER, 'loan.bookFromDeal', { ...terms, dealId: won });
  const row = loanRow(db, booked.id);
  assert.equal(row.borrower_company_id, companyId);
  assert.equal(row.product, 'equipment');
  assert.equal(row.original_amount_cents, 25_000_000);
  assert.equal(row.deal_id, won);
  const again = { ...terms, loanNumber: 'L-10', dealId: won };
  assert.notEqual(run(db, BANKER, 'loan.bookFromDeal', again).id, booked.id);
});

test('guarantors name exactly one party and follow the limit rules', () => {
  const { db, input } = newLoan();
  const loan = run(db, BANKER, 'loan.create', input);
  const contactId = addContact(db, 'Pat Owner');
  const other = addCompany(db, 'Holdings LLC');
  const add = (change: Record<string, unknown>, actor = BANKER) =>
    run(db, actor, 'loanGuarantor.add', { loanId: loan.id, guarantee: 'unlimited', ...change });
  assert.equal(
    statusOf(() => add({ contactId }, ANALYST)),
    403,
  );
  assert.equal(
    statusOf(() => add({})),
    400,
  );
  assert.equal(
    statusOf(() => add({ contactId, companyId: other })),
    400,
  );
  assert.equal(
    statusOf(() => add({ contactId, limitCents: 100 })),
    400,
  );
  assert.equal(
    statusOf(() => add({ contactId, guarantee: 'limited' })),
    400,
  );
  assert.equal(
    statusOf(() => add({ contactId: 'nope' })),
    400,
  );
  assert.equal(
    statusOf(() => add({ companyId: other, loanId: 'nope' })),
    404,
  );
  const guarantor = add({ contactId, guarantee: 'limited', limitCents: 10_000_000 });
  add({ companyId: other });
  assert.equal(
    statusOf(() => add({ contactId })),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'loanGuarantor.remove', { id: guarantor.id }, 1)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'loanGuarantor.remove', { id: guarantor.id })),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'loanGuarantor.remove', { id: guarantor.id }, 2)),
    409,
  );
  run(db, OTHER_BANKER, 'loanGuarantor.remove', { id: guarantor.id }, 1);
  const left = db.prepare('SELECT count(*) AS n FROM loan_guarantors').get() as { n: number };
  assert.equal(left.n, 1);
});

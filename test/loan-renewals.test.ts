import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { renewalLookaheadDays, renewalsOf, renewalText } from '../src/domain/renewals.ts';
import { renewalsDueSection } from '../src/http/pages/today-renewals.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { csvLines, reader, start } from './reports-harness.ts';

const TODAY = '2026-12-16';

function maturingLoan(db: ReturnType<typeof freshDatabase>, name: string, maturityOn: string) {
  const companyId = addCompany(db, name);
  const loan = run(db, BANKER, 'loan.create', {
    borrowerCompanyId: companyId,
    product: 'term_loan',
    originalAmountCents: 250_000,
    loanNumber: `${name.slice(0, 3).toUpperCase()}-1`,
    status: 'booked',
    maturityOn,
    officerId: BANKER.id,
  });
  return { companyId, loanId: loan.id };
}

function renewalDeal(db: ReturnType<typeof freshDatabase>, companyId: string, loanId?: string) {
  return run(db, BANKER, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db),
    product: 'term_loan',
    requestedAmountCents: 250_000,
    expectedCloseOn: addDays(configuredToday(), 20),
    ...(loanId ? { renewsLoanId: loanId } : {}),
  });
}

test('a renewal deal links its loan; Today lists only maturities nobody has started', () => {
  const db = freshDatabase();
  const started = maturingLoan(db, 'Started Co', addDays(TODAY, 40));
  const waiting = maturingLoan(db, 'Waiting Co', addDays(TODAY, 100));
  maturingLoan(db, 'Later Co', addDays(TODAY, 200));
  const deal = renewalDeal(db, started.companyId, started.loanId);
  const renewals = renewalsOf(db, SYSTEM_SIGHT, [started.loanId, waiting.loanId]);
  const status = renewals.get(started.loanId);
  assert.equal(status?.state, 'open');
  assert.equal(renewalText(status), 'Renewal in progress: Lead');
  assert.equal(renewalText(renewals.get(waiting.loanId)), 'No renewal started');
  const section = renewalsDueSection(db, BANKER, TODAY).toString();
  assert.match(section, /Maturing with no renewal started \(1\)/);
  assert.match(section, /Waiting Co/);
  assert.doesNotMatch(section, /Started Co|Later Co/);
  assert.match(section, /renewsLoanId=/);
  run(db, BANKER, 'deal.lose', { id: deal.id, lostReason: 'withdrew' }, 1);
  assert.match(renewalsDueSection(db, BANKER, TODAY).toString(), /\(2\)/);
  const missing = { companyId: started.companyId, renewsLoanId: crypto.randomUUID() };
  assert.equal(
    statusOf(() => renewalDeal(db, missing.companyId, missing.renewsLoanId)),
    404,
  );
});

test('managers and admins set the look-ahead window; bankers cannot', () => {
  const db = freshDatabase();
  assert.equal(renewalLookaheadDays(db), 120);
  maturingLoan(db, 'Far Co', addDays(TODAY, 170));
  assert.equal(renewalsDueSection(db, BANKER, TODAY), '');
  const input = { id: 'main', renewalLookaheadDays: 180 };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loanSettings.update', input, 1)),
    403,
  );
  assert.equal(run(db, MANAGER, 'loanSettings.update', input, 1).version, 2);
  assert.equal(renewalLookaheadDays(db), 180);
  assert.match(renewalsDueSection(db, BANKER, TODAY).toString(), /Far Co/);
  run(db, ADMIN, 'loanSettings.update', { ...input, renewalLookaheadDays: 90 }, 2);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'loanSettings.update', { ...input, renewalLookaheadDays: 5 }, 3)),
    400,
  );
});

test('closing a loan records what became of it', () => {
  const db = freshDatabase();
  const { loanId } = maturingLoan(db, 'Closed Co', addDays(TODAY, 10));
  const close = { id: loanId, status: 'paid_off', closedOn: TODAY, renewalOutcome: 'other_lender' };
  run(db, BANKER, 'loan.close', close, 1);
  const row = db.prepare('SELECT renewal_outcome FROM loans WHERE id = ?').get(loanId);
  assert.deepEqual({ ...row }, { renewal_outcome: 'other_lender' });
  const bad = maturingLoan(db, 'Bad Co', addDays(TODAY, 10));
  const wrong = { id: bad.loanId, status: 'paid_off', closedOn: TODAY, renewalOutcome: 'sold' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.close', wrong, 1)),
    400,
  );
});

test('pages: key dates, Maturities, the loan page and the New money filter', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const today = configuredToday();
    const started = maturingLoan(db, 'Renewing Co', addDays(today, 30));
    const plain = maturingLoan(db, 'Quiet Co', addDays(today, 45));
    const renewal = renewalDeal(db, started.companyId, started.loanId);
    const newMoney = renewalDeal(db, plain.companyId);
    db.prepare('UPDATE deals SET name = ? WHERE id = ?').run('Fresh money deal', newMoney.id);
    db.prepare('UPDATE deals SET name = ? WHERE id = ?').run('Renewal deal one', renewal.id);
    const get = reader(harness, BANKER);
    const keyDates = (await get('/key-dates?days=90&kind=maturity')).text;
    assert.match(keyDates, new RegExp(`href="/deals/${renewal.id}">Renewal in progress: Lead`));
    assert.match(keyDates, /No renewal started/);
    assert.equal((keyDates.match(/Start renewal deal/g) ?? []).length, 1);
    const loans = csvLines((await get('/reports/maturities.csv?section=loans')).text);
    const renewing = loans.find((line) => line.includes('Renewing Co'));
    assert.equal(renewing?.at(-1), 'Renewal in progress: Lead');
    const loanPage = (await get(`/loans/${plain.loanId}`)).text;
    assert.match(loanPage, /No renewal started/);
    assert.match(loanPage, /What became of it/);
    const pipeline = async (choice: string) =>
      (await get(`/reports/pipeline.csv?owner=mine&renewal=${choice}`)).text;
    assert.match(await pipeline(''), /,2,/);
    assert.match(await pipeline('new'), /Total,1,/);
    assert.match(await pipeline('renewal'), /Total,1,/);
    const forecast = (choice: string) => get(`/reports/forecast?period=q0&renewal=${choice}`);
    assert.match((await forecast('renewal')).text, /<option value="renewal" selected>Renewals/);
    const settings = reader(harness, ANALYST);
    assert.equal((await settings('/admin/loans')).status, 403);
  } finally {
    harness.server.close();
  }
});

test('the new-deal form carries the loan it renews', async () => {
  const harness = await start();
  try {
    const page = await reader(harness, BANKER)('/deals/new?renewsLoanId=abc-1');
    assert.match(page.text, /<input type="hidden" name="renewsLoanId" value="abc-1" \/>/);
  } finally {
    harness.server.close();
  }
});

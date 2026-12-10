import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { configuredToday } from '../src/dates.ts';
import { metricsBySource } from '../src/http/pages/referral-data.ts';
import { addCompany, addContact, pipelineId, stageId } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';

function newSource(db: DatabaseSync, extra: Record<string, unknown> = {}) {
  return run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Lee CPA', ...extra });
}

function newDeal(db: DatabaseSync, sourceId: string | null, companyId = addCompany(db)) {
  return run(db, BANKER, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db),
    product: 'term_loan',
    requestedAmountCents: 1_000_000,
    referralSourceId: sourceId,
  });
}

function thanksTasks(db: DatabaseSync) {
  return db.prepare("SELECT * FROM tasks WHERE type = 'referral_thanks'").all() as Array<
    Record<string, unknown>
  >;
}

function websiteSourceId(db: DatabaseSync): string {
  const row = db.prepare("SELECT id FROM referral_sources WHERE system_key = 'concept_website'");
  return (row.get() as { id: string }).id;
}

test('referralSource.create defaults the name and owner, and refuses bad input', () => {
  const db = freshDatabase();
  const contact = addContact(db, 'Dana Lee');
  const created = run(db, BANKER, 'referralSource.create', {
    kind: 'attorney',
    contactId: contact,
  });
  const row = db.prepare('SELECT * FROM referral_sources WHERE id = ?').get(created.id) as Record<
    string,
    unknown
  >;
  assert.equal(row.name, 'Dana Lee');
  assert.equal(row.owner_id, BANKER.id);
  assert.equal(row.created_by, BANKER.id);
  const both = { kind: 'cpa', contactId: contact, companyId: addCompany(db) };
  assert.equal(
    statusOf(() => run(db, BANKER, 'referralSource.create', both)),
    400,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'referralSource.create', { kind: 'cpa' })),
    400,
  );
  const analystInput = { kind: 'cpa', name: 'x' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'referralSource.create', analystInput)),
    403,
  );
});

test('referralSource.update is versioned and only managers move the owner', () => {
  const db = freshDatabase();
  const source = newSource(db);
  const input = { id: source.id, kind: 'broker', name: 'Lee Brokers', ownerId: BANKER.id };
  const updated = run(db, BANKER, 'referralSource.update', input, source.version);
  assert.equal(updated.version, 2);
  assert.equal(
    statusOf(() => run(db, BANKER, 'referralSource.update', input, 1)),
    409,
  );
  const moved = { ...input, ownerId: OTHER_BANKER.id };
  assert.equal(
    statusOf(() => run(db, BANKER, 'referralSource.update', moved, 2)),
    403,
  );
  run(db, MANAGER, 'referralSource.update', moved, 2);
  assert.equal(
    statusOf(() => run(db, ANALYST, 'referralSource.update', input, 3)),
    403,
  );
});

test('the concept website source cannot be deactivated or change kind', () => {
  const db = freshDatabase();
  const id = websiteSourceId(db);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'referralSource.deactivate', { id }, 1)),
    409,
  );
  const input = { id, kind: 'other', name: 'Website', ownerId: null };
  assert.equal(
    statusOf(() => run(db, MANAGER, 'referralSource.update', input, 1)),
    409,
  );
  const renamed = run(db, MANAGER, 'referralSource.update', { ...input, kind: 'website' }, 1);
  assert.equal(renamed.version, 2);
});

test('deactivate and activate toggle a source; an inactive source cannot be set on a deal', () => {
  const db = freshDatabase();
  const source = newSource(db);
  const off = run(db, BANKER, 'referralSource.deactivate', { id: source.id }, 1);
  const again = () => run(db, BANKER, 'referralSource.deactivate', { id: source.id }, 2);
  assert.equal(statusOf(again), 409);
  const deal = newDeal(db, null);
  const setInput = { id: deal.id, referralSourceId: source.id };
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.setReferral', setInput, 1)),
    409,
  );
  run(db, BANKER, 'referralSource.activate', { id: source.id }, off.version);
  assert.equal(run(db, BANKER, 'deal.setReferral', setInput, 1).version, 2);
  const analyst = () => run(db, ANALYST, 'referralSource.activate', { id: source.id }, 3);
  assert.equal(statusOf(analyst), 403);
});

test('deal.setReferral sets the company first referral once', () => {
  const db = freshDatabase();
  const first = newSource(db);
  const second = newSource(db, { name: 'Other CPA' });
  const companyId = addCompany(db);
  const deal = newDeal(db, null, companyId);
  const later = newDeal(db, null, companyId);
  run(db, BANKER, 'deal.setReferral', { id: deal.id, referralSourceId: first.id }, 1);
  const company = () =>
    db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as Record<string, unknown>;
  assert.equal(company().first_referral_source_id, first.id);
  const referred = db.prepare('SELECT referred_on FROM deals WHERE id = ?').get(deal.id);
  assert.deepEqual({ ...referred }, { referred_on: configuredToday() });
  run(db, BANKER, 'deal.setReferral', { id: later.id, referralSourceId: second.id }, 1);
  assert.equal(company().first_referral_source_id, first.id);
  const audits = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'company' AND record_id = ?")
    .get(companyId) as { n: number };
  assert.equal(audits.n, 1);
});

test('company.setFirstReferral is for managers and versioned', () => {
  const db = freshDatabase();
  const source = newSource(db);
  const companyId = addCompany(db);
  const input = { id: companyId, referralSourceId: source.id };
  assert.equal(
    statusOf(() => run(db, BANKER, 'company.setFirstReferral', input, 1)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, MANAGER, 'company.setFirstReferral', input, 5)),
    409,
  );
  run(db, MANAGER, 'company.setFirstReferral', input, 1);
  run(db, MANAGER, 'company.setFirstReferral', { id: companyId, referralSourceId: null }, 2);
  const row = db.prepare('SELECT first_referral_source_id AS id FROM companies WHERE id = ?');
  assert.deepEqual({ ...row.get(companyId) }, { id: null });
});

test('winning a deal referred by an outside source opens one thank-you task', () => {
  const db = freshDatabase();
  const source = newSource(db);
  const deal = newDeal(db, source.id);
  assert.equal(thanksTasks(db).length, 0);
  run(db, BANKER, 'deal.win', { id: deal.id, closedOn: '2026-12-01' }, 1);
  const [task, ...rest] = thanksTasks(db);
  assert.equal(rest.length, 0);
  assert.equal(task?.title, 'Thank Lee CPA for referring Acme Bakery LLC');
  assert.equal(task?.owner_id, BANKER.id);
  assert.equal(task?.due_on, '2026-12-04');
  assert.equal(task?.deal_id, deal.id);
  assert.equal(task?.system_key, `referral_thanks:${deal.id}`);
  const audit = db.prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'task'").get();
  assert.deepEqual({ ...audit }, { n: 1 });
  const lead = stageId(db, pipelineId(db), 'lead');
  run(db, MANAGER, 'deal.reopen', { id: deal.id, stageId: lead }, 2);
  run(db, BANKER, 'deal.win', { id: deal.id }, 3);
  assert.equal(thanksTasks(db).length, 1);
});

test('no thank-you task for website, campaign or event sources, or without a source', () => {
  const db = freshDatabase();
  const sources = [
    websiteSourceId(db),
    newSource(db, { kind: 'campaign', name: 'Spring mailer' }).id,
    newSource(db, { kind: 'event', name: 'Expo' }).id,
    null,
  ];
  for (const sourceId of sources) {
    const deal = newDeal(db, sourceId);
    run(db, BANKER, 'deal.win', { id: deal.id }, 1);
  }
  assert.equal(thanksTasks(db).length, 0);
});

test('metrics count referred, won, lost and open deals and booked loans', () => {
  const db = freshDatabase();
  const source = newSource(db);
  const won = newDeal(db, source.id);
  const lost = newDeal(db, source.id);
  newDeal(db, source.id);
  newDeal(db, null);
  run(db, BANKER, 'deal.win', { id: won.id, closedAmountCents: 500_000 }, 1);
  run(db, BANKER, 'deal.lose', { id: lost.id, lostReason: 'withdrew' }, 1);
  const terms = { status: 'booked', loanNumber: 'L-1', maturityOn: '2030-01-01', dealId: won.id };
  run(db, BANKER, 'loan.bookFromDeal', terms);
  run(db, BANKER, 'loan.bookFromDeal', { ...terms, loanNumber: 'L-2', status: 'pending' });
  const metrics = metricsBySource(db, SYSTEM_SIGHT, '2000-01-01').get(source.id);
  const expected = { referred: 3, won: 1, wonCents: 500_000, loans: 1, loanCents: 500_000 };
  assert.deepEqual(metrics, expected);
  assert.equal(metricsBySource(db, SYSTEM_SIGHT, '2999-01-01').get(source.id), undefined);
});

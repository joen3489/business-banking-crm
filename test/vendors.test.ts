import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { listOrders, overdueCount, turnaroundOf } from '../src/http/pages/vendor-data.ts';
import { addCompany, addContact } from './deal-helpers.ts';
import { makeDeal, makeVendor } from './vendor-helpers.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';

function engage(db: DatabaseSync, dealId: string, vendorId: string, orderedOn: string) {
  return run(db, BANKER, 'dealVendor.add', {
    dealId,
    vendorId,
    category: 'appraiser',
    orderedOn,
    feeCents: 350_000,
  });
}

test('a manager marks a company a vendor; bankers and analysts cannot', () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Acme Appraisals');
  const input = { companyId, categories: ['appraiser'] };
  assert.equal(
    statusOf(() => run(db, BANKER, 'vendor.create', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'vendor.create', input)),
    403,
  );
  const created = run(db, MANAGER, 'vendor.create', { ...input, reviewOn: '2027-06-01' });
  const row = db.prepare('SELECT * FROM vendors WHERE id = ?').get(created.id);
  assert.equal(row?.status, 'approved');
  assert.equal(row?.review_on, '2027-06-01');
  assert.equal(
    statusOf(() => run(db, MANAGER, 'vendor.create', input)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, MANAGER, 'vendor.create', { companyId, categories: ['bogus'] })),
    409,
  );
  const other = addCompany(db, 'Other Co');
  assert.equal(
    statusOf(() => run(db, MANAGER, 'vendor.create', { companyId: other, categories: ['bogus'] })),
    400,
  );
});

test('writers edit categories and notes; only managers change status', () => {
  const db = freshDatabase();
  const { companyId } = makeVendor(db);
  run(db, BANKER, 'vendor.update', { companyId, categories: ['title'], notes: 'Fast closer' }, 1);
  const categories = db.prepare('SELECT category FROM vendor_categories').all();
  assert.deepEqual(
    categories.map((row) => row.category),
    ['title'],
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'vendor.update', { companyId, categories: ['title'] })),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'vendor.setStatus', { companyId, status: 'on_watch' })),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'vendor.update', { companyId, categories: ['title'], notes: 'x' }, 1),
    ),
    409,
  );
  run(
    db,
    MANAGER,
    'vendor.setStatus',
    { companyId, status: 'on_watch', reviewOn: '2027-01-15' },
    2,
  );
  const row = db.prepare('SELECT status, review_on, notes FROM vendors').get();
  assert.deepEqual(
    { ...row },
    { status: 'on_watch', review_on: '2027-01-15', notes: 'Fast closer' },
  );
});

test('engaging a vendor: on watch is allowed, do not use is refused', () => {
  const db = freshDatabase();
  const dealId = makeDeal(db);
  const watch = makeVendor(db, 'Watched Appraisals', 'on_watch');
  engage(db, dealId, watch.vendorId, '2026-12-01');
  const banned = makeVendor(db, 'Banned Appraisals', 'do_not_use');
  assert.equal(
    statusOf(() => engage(db, dealId, banned.vendorId, '2026-12-01')),
    409,
  );
  const ok = makeVendor(db, 'Good Appraisals');
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'dealVendor.add', { dealId, vendorId: ok.vendorId, category: 'title' }),
    ),
    400,
  );
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'dealVendor.add', { dealId, vendorId: ok.vendorId, category: 'appraiser' }),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'dealVendor.add', {
        dealId,
        vendorId: ok.vendorId,
        category: 'appraiser',
        contactId: crypto.randomUUID(),
      }),
    ),
    404,
  );
});

test('another banker follows the existing deal rules and may work any deal', () => {
  const db = freshDatabase();
  const dealId = makeDeal(db, BANKER);
  const { vendorId, companyId } = makeVendor(db);
  const contactId = addContact(db);
  run(db, MANAGER, 'companyContact.add', { companyId, contactId, role: 'other' });
  const added = run(db, OTHER_BANKER, 'dealVendor.add', {
    dealId,
    vendorId,
    category: 'appraiser',
    contactId,
    orderedOn: '2026-12-01',
  });
  assert.ok(added.id);
});

test('receive, cancel and update keep the engagement consistent', () => {
  const db = freshDatabase();
  const dealId = makeDeal(db);
  const { vendorId } = makeVendor(db);
  const first = engage(db, dealId, vendorId, '2026-12-01');
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'dealVendor.receive', { id: first.id, receivedOn: '2026-11-30' }, 1),
    ),
    400,
  );
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'dealVendor.receive', { id: first.id, receivedOn: '2026-12-05' }, 1),
    ),
    403,
  );
  run(db, BANKER, 'dealVendor.receive', { id: first.id, receivedOn: '2026-12-05' }, 1);
  const row = db.prepare('SELECT status, received_on, fee_cents FROM deal_vendors').get();
  assert.deepEqual(
    { ...row },
    { status: 'received', received_on: '2026-12-05', fee_cents: 350_000 },
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'dealVendor.cancel', { id: first.id }, 2)),
    409,
  );
  const second = engage(db, dealId, vendorId, '2026-12-02');
  run(db, BANKER, 'dealVendor.cancel', { id: second.id }, 1);
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'dealVendor.update', { id: second.id, orderedOn: '2026-12-03' }, 2),
    ),
    409,
  );
  run(
    db,
    BANKER,
    'dealVendor.update',
    { id: first.id, orderedOn: '2026-12-02', feeCents: 1000 },
    2,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'dealVendor.update', { id: first.id, orderedOn: '2026-12-09' }, 3),
    ),
    400,
  );
});

test('turnaround is the average days from ordered to received, in SQL', () => {
  const db = freshDatabase();
  const dealId = makeDeal(db);
  const { vendorId } = makeVendor(db);
  const one = engage(db, dealId, vendorId, '2026-11-01');
  const two = engage(db, dealId, vendorId, '2026-11-10');
  engage(db, dealId, vendorId, '2026-11-12');
  run(db, BANKER, 'dealVendor.receive', { id: one.id, receivedOn: '2026-11-11' }, 1);
  run(db, BANKER, 'dealVendor.receive', { id: two.id, receivedOn: '2026-11-25' }, 1);
  const stats = turnaroundOf(db, SYSTEM_SIGHT, vendorId);
  assert.equal(stats.received, 2);
  assert.equal(stats.averageDays, 12.5);
});

test('overdue means ordered more than 21 days ago and not received', () => {
  const db = freshDatabase();
  const dealId = makeDeal(db, BANKER);
  const otherDeal = makeDeal(db, OTHER_BANKER);
  const { vendorId } = makeVendor(db);
  engage(db, dealId, vendorId, '2026-11-18');
  engage(db, dealId, vendorId, '2026-11-20');
  engage(db, otherDeal, vendorId, '2026-10-01');
  const received = engage(db, dealId, vendorId, '2026-10-01');
  run(db, BANKER, 'dealVendor.receive', { id: received.id, receivedOn: '2026-10-05' }, 1);
  assert.equal(overdueCount(db, SYSTEM_SIGHT, BANKER.id, '2026-12-10'), 1);
  assert.equal(overdueCount(db, SYSTEM_SIGHT, null, '2026-12-10'), 2);
  const orders = listOrders(db, SYSTEM_SIGHT, { overdue: true, ownerId: null }, '2026-12-10');
  assert.equal(orders.length, 2);
});

test('ordering a received engagement after its received date is refused with a plain message', () => {
  const db = freshDatabase();
  const dealId = makeDeal(db);
  const { vendorId } = makeVendor(db);
  const order = engage(db, dealId, vendorId, '2026-12-01');
  run(db, BANKER, 'dealVendor.receive', { id: order.id, receivedOn: '2026-12-05' }, 1);
  assert.throws(
    () => run(db, BANKER, 'dealVendor.update', { id: order.id, orderedOn: '2026-12-09' }, 2),
    /cannot be ordered after it was received/,
  );
});

import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { scorecardOf } from '../src/http/pages/vendor-scorecard.ts';
import { sweepVendorReviews } from '../src/vendors/review-runner.ts';
import { addContact } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import { makeDeal, makeVendor } from './vendor-helpers.ts';

function link(db: DatabaseSync, companyId: string, contactId: string) {
  run(db, MANAGER, 'companyContact.add', { companyId, contactId, role: 'other' });
}

function order(db: DatabaseSync, vendorId: string, extra: Record<string, unknown> = {}) {
  return run(db, BANKER, 'dealVendor.add', {
    dealId: makeDeal(db),
    vendorId,
    category: 'appraiser',
    ...extra,
  });
}

test('an engagement contact must work at the vendor; a new contact is created there', () => {
  const db = freshDatabase();
  const { companyId, vendorId } = makeVendor(db);
  const staff = addContact(db, 'Vera Vendor');
  link(db, companyId, staff);
  const outsider = addContact(db, 'Olive Outsider');
  assert.equal(
    statusOf(() => order(db, vendorId, { contactId: outsider })),
    400,
  );
  const good = order(db, vendorId, { contactId: staff });
  const stored = db.prepare('SELECT contact_id FROM deal_vendors WHERE id = ?').get(good.id);
  assert.equal(stored?.contact_id, staff);
  assert.equal(
    statusOf(() => order(db, vendorId, { contactId: staff, newContactName: 'Both Given' })),
    400,
  );
  const created = order(db, vendorId, { newContactName: 'Nina Newhire' });
  const row = db
    .prepare(
      `SELECT k.display_name, k.first_name, k.last_name, cc.company_id
       FROM deal_vendors e JOIN contacts k ON k.id = e.contact_id
       JOIN company_contacts cc ON cc.contact_id = k.id WHERE e.id = ?`,
    )
    .get(created.id);
  assert.deepEqual(
    { ...row },
    {
      display_name: 'Nina Newhire',
      first_name: 'Nina',
      last_name: 'Newhire',
      company_id: companyId,
    },
  );
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'dealVendor.add', { dealId: makeDeal(db), vendorId, category: 'appraiser' }),
    ),
    403,
  );
});

test('the category of an engagement changes only to one the vendor works in', () => {
  const db = freshDatabase();
  const { vendorId } = makeVendor(db);
  const added = order(db, vendorId, { orderedOn: '2026-12-01' });
  const base = { id: added.id, orderedOn: '2026-12-01', feeCents: null, contactId: null };
  run(db, BANKER, 'dealVendor.update', { ...base, category: 'environmental' }, 1);
  assert.equal(db.prepare('SELECT category FROM deal_vendors').get()?.category, 'environmental');
  assert.equal(
    statusOf(() => run(db, BANKER, 'dealVendor.update', { ...base, category: 'title' }, 2)),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'dealVendor.update', { ...base, category: 'appraiser' }, 2)),
    403,
  );
});

function reviewTasks(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT title, status, due_on, owner_id FROM tasks WHERE system_key LIKE 'vendor_review:%'",
    )
    .all();
}

test('review tasks open once within 14 days, close when the date moves forward', () => {
  const db = freshDatabase();
  const { companyId } = makeVendor(db, 'Review Me Appraisals');
  run(
    db,
    MANAGER,
    'vendor.setStatus',
    { companyId, status: 'approved', reviewOn: '2027-01-20' },
    1,
  );
  assert.equal(sweepVendorReviews(db, '2026-12-10'), false);
  assert.equal(reviewTasks(db).length, 0);
  assert.equal(sweepVendorReviews(db, '2027-01-06'), true);
  assert.deepEqual(
    reviewTasks(db).map((task) => ({ ...task })),
    [
      {
        title: 'Review vendor Review Me Appraisals',
        status: 'open',
        due_on: '2027-01-20',
        owner_id: MANAGER.id,
      },
    ],
  );
  assert.equal(sweepVendorReviews(db, '2027-01-07'), false);
  assert.equal(reviewTasks(db).length, 1);
  run(
    db,
    MANAGER,
    'vendor.setStatus',
    { companyId, status: 'approved', reviewOn: '2027-07-20' },
    2,
  );
  assert.equal(reviewTasks(db)[0]?.status, 'cancelled');
  assert.equal(sweepVendorReviews(db, '2027-01-08'), false);
  assert.equal(sweepVendorReviews(db, '2027-07-10'), true);
  assert.deepEqual(
    reviewTasks(db).map((task) => task.status),
    ['cancelled', 'open'],
  );
});

test('do not use vendors get no review task, and only the review run may sweep', () => {
  const db = freshDatabase();
  const { companyId } = makeVendor(db, 'Banned Appraisals', 'do_not_use');
  run(
    db,
    MANAGER,
    'vendor.setStatus',
    { companyId, status: 'do_not_use', reviewOn: '2020-01-01' },
    1,
  );
  assert.equal(sweepVendorReviews(db, '2026-12-10'), false);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'vendor.reviewSweep', { today: '2026-12-10' })),
    403,
  );
});

test('the scorecard counts the last 12 months in SQL and shows no data as empty', () => {
  const db = freshDatabase();
  const { vendorId } = makeVendor(db);
  assert.equal(scorecardOf(db, SYSTEM_SIGHT, '2026-12-10', vendorId).engagements, 0);
  assert.equal(scorecardOf(db, SYSTEM_SIGHT, '2026-12-10', vendorId).averageDays, null);
  const receive = (orderedOn: string, receivedOn: string, feeCents: number) => {
    const added = order(db, vendorId, { orderedOn, feeCents });
    run(db, BANKER, 'dealVendor.receive', { id: added.id, receivedOn }, 1);
  };
  receive('2026-11-01', '2026-11-11', 100_000);
  receive('2026-10-01', '2026-10-21', 200_000);
  receive('2026-09-01', '2026-10-15', 600_000);
  receive('2024-01-01', '2024-01-05', 900_000);
  const cancelled = order(db, vendorId, { orderedOn: '2026-12-01' });
  run(db, BANKER, 'dealVendor.cancel', { id: cancelled.id }, 1);
  const card = scorecardOf(db, SYSTEM_SIGHT, '2026-12-10', vendorId);
  assert.equal(card.engagements, 4);
  assert.equal(card.received, 3);
  assert.equal(card.onTime, 2);
  assert.equal(card.averageDays, (10 + 20 + 44) / 3);
  assert.equal(card.medianDays, 20);
  assert.equal(card.averageFeeCents, 300_000);
  assert.equal(card.cancelled, 1);
});

async function withApp(
  actor: Actor,
  body: (get: (path: string) => Promise<Response>, db: DatabaseSync) => Promise<void>,
) {
  const db = freshDatabase();
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = createSession(db, actor.id);
  assert.ok(findSession(db, token));
  const get = (path: string) =>
    fetch(`${base}${path}`, { headers: { cookie: `crm_session=${token}` }, redirect: 'manual' });
  try {
    await body(get, db);
  } finally {
    server.close();
  }
}

test('vendor and order CSV exports respect filters', async () => {
  await withApp(ANALYST, async (get, db) => {
    makeVendor(db, 'Acme Appraisals');
    const banned = makeVendor(db, 'Shady Appraisals');
    run(db, MANAGER, 'vendor.setStatus', { companyId: banned.companyId, status: 'do_not_use' }, 1);
    const all = await get('/vendors.csv');
    assert.match(all.headers.get('content-type') ?? '', /text\/csv/);
    const text = await all.text();
    assert.match(text, /Acme Appraisals/);
    assert.match(text, /Shady Appraisals/);
    assert.match(text, /Received on time/);
    assert.match(text, /Acme Appraisals,Appraiser; Environmental,Approved/);
    const approved = await (await get('/vendors.csv?status=approved')).text();
    assert.doesNotMatch(approved, /Shady/);
    const vendor = db.prepare('SELECT id FROM vendors WHERE status = ?').get('approved');
    order(db, String(vendor?.id), { orderedOn: '2026-12-01', feeCents: 350_000 });
    const orders = await (await get('/vendors/orders.csv')).text();
    assert.match(orders, /Acme Appraisals,Appraiser,,2026-12-01,,ordered,350000/);
    const none = await (await get('/vendors/orders.csv?overdue=1')).text();
    assert.doesNotMatch(none, /Acme/);
    const page = await (await get('/vendors?status=approved')).text();
    assert.match(page, /\/vendors\.csv\?status=approved/);
  });
});

test('the deal page offers only the vendor contacts and a new-contact field', async () => {
  await withApp(BANKER, async (get, db) => {
    const { companyId, vendorId } = makeVendor(db, 'Acme Appraisals');
    const staff = addContact(db, 'Vera Vendor');
    link(db, companyId, staff);
    addContact(db, 'Olive Outsider');
    const dealId = makeDeal(db);
    const added = run(db, BANKER, 'dealVendor.add', { dealId, vendorId, category: 'appraiser' });
    assert.ok(added.id);
    const text = await (await get(`/deals/${dealId}`)).text();
    assert.match(text, /Vera Vendor \(Acme Appraisals\)/);
    const start = text.indexOf('name="vendorChoice"');
    const picker = text.slice(start, text.indexOf('name="newContactName"', start));
    assert.match(picker, /Vera Vendor/);
    assert.doesNotMatch(picker, /Olive Outsider/);
    assert.match(text, /newContactName/);
  });
});

test('the company vendor panel shows the scorecard, with dashes when empty', async () => {
  await withApp(MANAGER, async (get, db) => {
    const { companyId } = makeVendor(db, 'Acme Appraisals');
    const text = await (await get(`/companies/${companyId}`)).text();
    assert.match(text, /Last 12 months/);
    assert.match(text, /received on time —/);
  });
});

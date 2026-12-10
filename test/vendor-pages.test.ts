import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { configuredToday } from '../src/dates.ts';
import { createApp } from '../src/http/app.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';
import { makeDeal, makeVendor } from './vendor-helpers.ts';

type Harness = { db: DatabaseSync; server: Server; base: string };

async function start(): Promise<Harness> {
  const db = freshDatabase();
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function client(harness: Harness, actor: Actor) {
  const token = createSession(harness.db, actor.id);
  const csrf = findSession(harness.db, token)?.csrfToken ?? '';
  const headers = { cookie: `crm_session=${token}` };
  return {
    get: (path: string) => fetch(`${harness.base}${path}`, { headers, redirect: 'manual' }),
    post: (path: string, fields: Record<string, string>) =>
      fetch(`${harness.base}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...headers,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        },
        body: new URLSearchParams({ _csrf: csrf, idempotencyKey: crypto.randomUUID(), ...fields }),
      }),
  };
}

test('the vendor list filters by category, status and review date', async () => {
  const harness = await start();
  try {
    makeVendor(harness.db, 'Acme Appraisals');
    const banned = makeVendor(harness.db, 'Shady Appraisals');
    run(
      harness.db,
      MANAGER,
      'vendor.setStatus',
      {
        companyId: banned.companyId,
        status: 'do_not_use',
        reviewOn: '2020-01-01',
      },
      1,
    );
    const web = client(harness, ANALYST);
    const all = await (await web.get('/vendors')).text();
    assert.match(all, /Acme Appraisals/);
    assert.match(all, /Shady Appraisals/);
    const approved = await (await web.get('/vendors?status=approved')).text();
    assert.doesNotMatch(approved, /Shady Appraisals/);
    const due = await (await web.get('/vendors?review=on')).text();
    assert.match(due, /Shady Appraisals/);
    assert.doesNotMatch(due, /Acme Appraisals/);
    const none = await (await web.get('/vendors?category=title')).text();
    assert.match(none, /No vendors match/);
  } finally {
    harness.server.close();
  }
});

test('the deal page adds an engagement from the picker and refuses do not use', async () => {
  const harness = await start();
  try {
    const dealId = makeDeal(harness.db);
    const good = makeVendor(harness.db, 'Good Appraisals');
    const watched = makeVendor(harness.db, 'Watched Appraisals', 'on_watch');
    const banned = makeVendor(harness.db, 'Banned Appraisals', 'do_not_use');
    const web = client(harness, BANKER);
    const form = await (await web.get(`/deals/${dealId}`)).text();
    assert.match(form, /Appraiser: Good Appraisals/);
    assert.match(form, /Appraiser: Watched Appraisals \(on watch/);
    assert.doesNotMatch(form, /Banned Appraisals/);
    const added = await web.post(`/deals/${dealId}/vendors`, {
      vendorChoice: `${good.vendorId}:appraiser`,
      orderedOn: '2026-12-01',
      feeDollars: '3,500.00',
    });
    assert.equal(added.status, 303);
    const row = harness.db.prepare('SELECT fee_cents, status FROM deal_vendors').get();
    assert.deepEqual({ ...row }, { fee_cents: 350_000, status: 'ordered' });
    const refused = await web.post(`/deals/${dealId}/vendors`, {
      vendorChoice: `${banned.vendorId}:appraiser`,
      orderedOn: '2026-12-01',
    });
    assert.equal(refused.status, 409);
    await web.post(`/deals/${dealId}/vendors`, {
      vendorChoice: `${watched.vendorId}:appraiser`,
      orderedOn: '2026-12-01',
    });
    const shown = await (await web.get(`/deals/${dealId}`)).text();
    assert.match(shown, /On watch/);
    const id = (harness.db.prepare('SELECT id FROM deal_vendors LIMIT 1').get() as { id: string })
      .id;
    const received = await web.post(`/deals/${dealId}/vendors/${id}/receive`, {
      receivedOn: '2026-12-08',
      expectedVersion: '1',
    });
    assert.equal(received.status, 303);
    const wrongDeal = await web.post(`/deals/${makeDeal(harness.db)}/vendors/${id}/cancel`, {});
    assert.equal(wrongDeal.status, 404);
  } finally {
    harness.server.close();
  }
});

test('the company page shows the vendor section; analysts cannot change it', async () => {
  const harness = await start();
  try {
    const dealId = makeDeal(harness.db);
    const { companyId, vendorId } = makeVendor(harness.db);
    const order = run(harness.db, BANKER, 'dealVendor.add', {
      dealId,
      vendorId,
      category: 'appraiser',
      orderedOn: '2026-12-01',
    });
    run(harness.db, BANKER, 'dealVendor.receive', { id: order.id, receivedOn: '2026-12-06' }, 1);
    const page = await (await client(harness, ANALYST).get(`/companies/${companyId}`)).text();
    assert.match(page, /received on time 100%/);
    assert.match(page, /5\.0 days/);
    assert.doesNotMatch(page, /Edit categories and notes/);
    const banker = await (await client(harness, BANKER).get(`/companies/${companyId}`)).text();
    assert.match(banker, /Edit categories and notes/);
    assert.doesNotMatch(banker, /Change status or review date/);
    const blocked = await client(harness, ANALYST).post(`/companies/${companyId}/vendor/update`, {
      categories: 'title',
    });
    assert.equal(blocked.status, 403);
    const bankerStatus = await client(harness, BANKER).post(
      `/companies/${companyId}/vendor/status`,
      { status: 'do_not_use' },
    );
    assert.equal(bankerStatus.status, 403);
    const manager = await client(harness, MANAGER).post(`/companies/${companyId}/vendor/status`, {
      status: 'on_watch',
      reviewOn: '2027-02-01',
      expectedVersion: '1',
    });
    assert.equal(manager.status, 303);
  } finally {
    harness.server.close();
  }
});

test('Today shows one overdue line to the banker, only when there is something overdue', async () => {
  const harness = await start();
  try {
    const dealId = makeDeal(harness.db, BANKER);
    const { vendorId } = makeVendor(harness.db);
    const web = client(harness, BANKER);
    assert.doesNotMatch(await (await web.get('/')).text(), /Vendor reports overdue/);
    const today = configuredToday();
    run(harness.db, BANKER, 'dealVendor.add', {
      dealId,
      vendorId,
      category: 'appraiser',
      orderedOn: addDays(today, -22),
    });
    run(harness.db, BANKER, 'dealVendor.add', {
      dealId,
      vendorId,
      category: 'appraiser',
      orderedOn: addDays(today, -21),
    });
    const text = await (await web.get('/')).text();
    assert.match(text, /Vendor reports overdue: 1/);
    assert.match(text, /\/vendors\/orders\?overdue=1&amp;owner=mine/);
    const orders = await (await web.get('/vendors/orders?overdue=1&owner=mine')).text();
    assert.match(orders, /Acme Appraisals/);
    assert.doesNotMatch(await (await client(harness, ANALYST).get('/')).text(), /Vendor reports/);
  } finally {
    harness.server.close();
  }
});

import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';
import type { Actor } from '../src/auth/actor.ts';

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

function seed(db: DatabaseSync) {
  const big = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Zed CPA' });
  const small = run(db, BANKER, 'referralSource.create', { kind: 'attorney', name: 'Ann Law' });
  const make = (name: string, sourceId: string) =>
    run(db, BANKER, 'deal.create', {
      companyId: addCompany(db, `${name} Co`),
      pipelineId: pipelineId(db),
      product: 'term_loan',
      name,
      requestedAmountCents: 100_000,
      referralSourceId: sourceId,
    });
  const bigDeal = make('Big deal', big.id);
  const smallDeal = make('Small deal', small.id);
  run(db, BANKER, 'deal.win', { id: bigDeal.id, closedAmountCents: 900_000 }, 1);
  run(db, BANKER, 'deal.win', { id: smallDeal.id, closedAmountCents: 100_000 }, 1);
  return { big, small, bigDeal };
}

test('the list shows metrics, sorts by won amount, filters, and exports CSV', async () => {
  const harness = await start();
  try {
    seed(harness.db);
    const web = client(harness, ANALYST);
    const byName = await (await web.get('/referral-sources')).text();
    assert.ok(byName.indexOf('Ann Law') < byName.indexOf('Zed CPA'));
    assert.match(byName, /\$9,000(?!\.)/);
    assert.doesNotMatch(byName, /New source/);
    const byWon = await (await web.get('/referral-sources?sort=won')).text();
    assert.ok(byWon.indexOf('Zed CPA') < byWon.indexOf('Ann Law'));
    const attorneys = await (await web.get('/referral-sources?kind=attorney')).text();
    assert.doesNotMatch(attorneys, /Zed CPA/);
    const csv = await (await web.get('/referral-sources.csv?sort=won')).text();
    assert.match(csv, /^Source,Kind,Linked to,Owner,Active,Last contacted,Deals referred/);
    assert.match(csv, /Zed CPA,CPA,,Test Banker,Yes,,1,1,9000\.00,0,0\.00/);
    assert.equal((await client(harness, ANALYST).get('/referral-sources/new')).status, 403);
  } finally {
    harness.server.close();
  }
});

test('a source page shows its figures and deals; forms create, edit and deactivate', async () => {
  const harness = await start();
  try {
    const { big } = seed(harness.db);
    const web = client(harness, BANKER);
    const page = await (await web.get(`/referral-sources/${big.id}`)).text();
    assert.match(page, /Deals referred/);
    assert.match(page, /Big deal/);
    assert.match(page, /\$9,000(?!\.)/);
    assert.match(page, /Last 12 months/);
    const readOnly = await (
      await client(harness, ANALYST).get(`/referral-sources/${big.id}`)
    ).text();
    assert.doesNotMatch(readOnly, /Deactivate/);
    const created = await web.post('/referral-sources', { kind: 'broker', name: 'New Broker' });
    assert.equal(created.status, 303);
    const location = created.headers.get('location') ?? '';
    const off = await web.post(`${location}/deactivate`, { expectedVersion: '1' });
    assert.equal(off.status, 303);
    assert.match(await (await web.get(location)).text(), /Inactive/);
    assert.equal((await client(harness, ANALYST).post('/referral-sources', {})).status, 403);
    assert.equal((await web.get('/referral-sources/missing')).status, 404);
  } finally {
    harness.server.close();
  }
});

test('the deal and company pages carry the referral panels', async () => {
  const harness = await start();
  try {
    const { big, bigDeal } = seed(harness.db);
    const companyId = (
      harness.db.prepare('SELECT company_id FROM deals WHERE id = ?').get(bigDeal.id) as {
        company_id: string;
      }
    ).company_id;
    const dealPage = await (await client(harness, BANKER).get(`/deals/${bigDeal.id}`)).text();
    assert.match(dealPage, /Change referral source/);
    assert.match(dealPage, /action="\/deals\/[^"]+\/referral"/);
    const fresh = run(harness.db, BANKER, 'deal.create', {
      companyId,
      pipelineId: pipelineId(harness.db),
      product: 'term_loan',
    });
    const set = await client(harness, BANKER).post(`/deals/${fresh.id}/referral`, {
      referralSourceId: big.id,
      referredOn: '2026-12-01',
      expectedVersion: '1',
    });
    assert.equal(set.status, 303);
    const bankerCompany = await (
      await client(harness, BANKER).get(`/companies/${companyId}`)
    ).text();
    assert.match(bankerCompany, /Zed CPA/);
    assert.doesNotMatch(bankerCompany, /Correct first referral source/);
    const managerCompany = await (
      await client(harness, MANAGER).get(`/companies/${companyId}`)
    ).text();
    assert.match(managerCompany, /Correct first referral source/);
    const denied = await client(harness, BANKER).post(`/companies/${companyId}/first-referral`, {
      referralSourceId: big.id,
      expectedVersion: '2',
    });
    assert.equal(denied.status, 403);
  } finally {
    harness.server.close();
  }
});

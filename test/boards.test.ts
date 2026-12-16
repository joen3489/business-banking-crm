import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, addContact, dealRow, pipelineId, stageId } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';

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

function makeDeal(db: DatabaseSync, name: string, extra: Record<string, unknown> = {}) {
  return run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name,
    requestedAmountCents: 100_000,
    ...extra,
  });
}

test('the board shows a column per open stage with counts, totals and filters', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    makeDeal(db, 'Alpha');
    makeDeal(db, 'Bravo', { ownerId: null, requestedAmountCents: 250_000 });
    makeDeal(db, 'Sba deal', { product: 'equipment' });
    const moved = makeDeal(db, 'Charlie');
    run(
      db,
      BANKER,
      'deal.move',
      { id: moved.id, stageId: stageId(db, pipelineId(db), 'discovery') },
      1,
    );
    const won = makeDeal(db, 'Winner');
    run(db, BANKER, 'deal.win', { id: won.id }, 1);
    const lost = makeDeal(db, 'Loser');
    run(db, BANKER, 'deal.lose', { id: lost.id, lostReason: 'chose_another_lender' }, 1);
    db.prepare(
      "UPDATE deals SET stage_entered_at = '2020-01-01T00:00:00.000Z', created_at = '2020-01-01T00:00:00.000Z' WHERE name = 'Alpha'",
    ).run();
    db.prepare("UPDATE deals SET expected_close_on = '2020-01-01' WHERE name = 'Bravo'").run();
    const web = client(harness, BANKER);

    const index = await web.get('/boards');
    assert.equal(index.status, 303);
    assert.equal(index.headers.get('location'), '/boards/commercial');

    const body = await (await web.get('/boards/commercial?owner=')).text();
    assert.match(body, /Lead/);
    assert.match(body, /Discovery/);
    assert.doesNotMatch(body, /<h2>Booked<\/h2>/);
    assert.match(body, /3 deals/);
    assert.match(body, /Past due/);
    assert.match(body, />Stuck</);
    assert.match(body, /Unassigned/);
    assert.match(body, /Won, last 30 days/);
    assert.match(body, /\/deals\?status=won&amp;pipelineId=/);
    assert.match(body, /SBA lending/);

    const unassigned = await (await web.get('/boards/commercial?owner=unassigned')).text();
    assert.match(unassigned, /Bravo/);
    assert.doesNotMatch(unassigned, /board-card-name" href="[^"]+">Alpha/);
    const product = await (await web.get('/boards/commercial?owner=&product=equipment')).text();
    assert.match(product, /Sba deal/);
    assert.doesNotMatch(product, /board-card-name" href="[^"]+">Alpha/);
    const month = (await (await web.get('/boards/commercial?owner=&close=month')).text()).replace(
      /<datalist[\s\S]*?<\/datalist>/,
      '',
    );
    assert.doesNotMatch(month, /Bravo/);
    const other = await (await web.get('/boards/sba?owner=')).text();
    assert.doesNotMatch(other.replace(/<datalist[\s\S]*?<\/datalist>/, ''), /Alpha/);
    assert.equal((await web.get('/boards/nope')).status, 404);
  } finally {
    harness.server.close();
  }
});

test('moving a deal from the board returns to the board; other return paths are ignored', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const deal = makeDeal(db, 'Alpha');
    const target = stageId(db, pipelineId(db), 'discovery');
    const web = client(harness, MANAGER);
    const moved = await web.post(`/deals/${deal.id}/move`, {
      stageId: target,
      expectedVersion: '1',
      returnTo: '/boards/commercial',
    });
    assert.equal(moved.status, 303);
    assert.equal(moved.headers.get('location'), '/boards/commercial');
    assert.equal(dealRow(db, deal.id).stage_id, target);
    const back = await web.post(`/deals/${deal.id}/move`, {
      stageId: stageId(db, pipelineId(db), 'lead'),
      expectedVersion: '2',
      returnTo: 'https://evil.test/boards/x',
    });
    assert.equal(back.headers.get('location'), '/boards');
    const analyst = await client(harness, ANALYST).get('/boards/commercial');
    assert.doesNotMatch(await analyst.text(), /name="stageId"/);
  } finally {
    harness.server.close();
  }
});

test('board move forms carry the filtered board URL and the move returns there', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const deal = makeDeal(db, 'Alpha');
    const web = client(harness, BANKER);
    const url = '/boards/commercial?owner=mine&product=term_loan';
    const page = await (await web.get(url)).text();
    assert.match(
      page,
      /name="returnTo"\s+value="\/boards\/commercial\?owner=mine&amp;product=term_loan"/,
    );
    const moved = await web.post(`/deals/${deal.id}/move`, {
      stageId: stageId(db, pipelineId(db), 'discovery'),
      expectedVersion: '1',
      returnTo: url,
    });
    assert.equal(moved.headers.get('location'), url);
  } finally {
    harness.server.close();
  }
});

test('a returnTo that is not a same-origin board path falls back to the board root', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const deal = makeDeal(db, 'Alpha');
    const web = client(harness, MANAGER);
    let version = 1;
    for (const bad of ['//evil.test', 'https://evil.test', '/boards//evil.test', '/deals/x']) {
      const key = version % 2 === 1 ? 'discovery' : 'lead';
      const response = await web.post(`/deals/${deal.id}/move`, {
        stageId: stageId(db, pipelineId(db), key),
        expectedVersion: String(version),
        returnTo: bad,
      });
      assert.equal(response.headers.get('location'), '/boards', bad);
      version += 1;
    }
  } finally {
    harness.server.close();
  }
});

test('the deal and contact pages show the people panels and their forms', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const deal = makeDeal(db, 'Alpha');
    const contact = addContact(db, 'Pat Baker');
    db.prepare(
      `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, is_primary, created_at, updated_at)
       VALUES ('m1', ?, 'email', 'pat@example.test', 'pat@example.test', 1, 'x', 'x')`,
    ).run(contact);
    const web = client(harness, BANKER);
    const added = await web.post(`/deals/${deal.id}/contacts`, {
      contactId: contact,
      role: 'guarantor',
      makePrimary: 'on',
    });
    assert.equal(added.status, 303);
    const page = await (await web.get(`/deals/${deal.id}`)).text();
    assert.match(page, /People on this deal/);
    assert.match(page, /Pat Baker/);
    assert.match(page, /Guarantor/);
    assert.match(page, /Primary/);
    assert.match(page, /pat@example\.test/);
    assert.match(page, /\/contacts\/new\?companyId=/);
    const contactPage = await (await web.get(`/contacts/${contact}`)).text();
    assert.match(contactPage, /Alpha/);
    assert.match(contactPage, /Guarantor/);
    const analyst = await (await client(harness, ANALYST).get(`/deals/${deal.id}`)).text();
    assert.match(analyst, /Pat Baker/);
    assert.doesNotMatch(analyst, /Add a person/);
    const removed = await web.post(`/deals/${deal.id}/contacts/remove`, {
      contactId: contact,
      role: 'guarantor',
    });
    assert.equal(removed.status, 303);
    assert.equal(dealRow(db, deal.id).primary_contact_id, null);
    const duplicate = await web.post(`/deals/${deal.id}/contacts`, {
      contactId: contact,
      role: 'guarantor',
    });
    assert.equal(duplicate.status, 303);
    const again = await web.post(`/deals/${deal.id}/contacts`, {
      contactId: contact,
      role: 'guarantor',
    });
    assert.equal(again.status, 409);
  } finally {
    harness.server.close();
  }
});

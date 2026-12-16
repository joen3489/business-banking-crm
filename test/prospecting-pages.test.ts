import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, addContact } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run } from './helpers.ts';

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
    post: (path: string, fields: [string, string][]) =>
      fetch(`${harness.base}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...headers,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        },
        body: new URLSearchParams([
          ['_csrf', csrf],
          ['idempotencyKey', crypto.randomUUID()],
          ...fields,
        ]),
      }),
  };
}

function setup(harness: Harness) {
  const { db } = harness;
  const list = run(db, BANKER, 'prospectList.create', { name: 'Brokers to reach' });
  const people = ['Ann Alpha', 'Bob Beta', 'Cy Gamma'].map((name) => addContact(db, name));
  const company = addCompany(db, 'Delta Bakery LLC');
  const added = run(db, BANKER, 'prospectEntry.add', {
    listId: list.id,
    contactIds: people,
    companyIds: [company],
  }) as unknown as { ids: string[] };
  return { list, people, company, entries: added.ids };
}

test('the index shows a banker their own lists with counts; managers see all', async () => {
  const harness = await start();
  try {
    setup(harness);
    run(harness.db, OTHER_BANKER, 'prospectList.create', { name: 'Hidden list' });
    const mine = await (await client(harness, BANKER).get('/prospecting')).text();
    assert.match(mine, /Brokers to reach/);
    assert.match(mine, /New <strong>4<\/strong>/);
    assert.doesNotMatch(mine, /Hidden list/);
    const all = await (await client(harness, MANAGER).get('/prospecting')).text();
    assert.match(all, /Hidden list/);
    assert.match(all, /Brokers to reach/);
    const nav = await (await client(harness, ANALYST).get('/prospecting')).text();
    assert.match(nav, /Prospecting/);
  } finally {
    harness.server.close();
  }
});

test('a list page shows entries, filters and exports CSV; another banker is refused', async () => {
  const harness = await start();
  try {
    const { list, people } = setup(harness);
    run(harness.db, BANKER, 'activity.log', {
      kind: 'call',
      subject: 'Call',
      occurredAt: `${addDays(configuredToday(), -3)}T15:00`,
      contactId: people[0],
      direction: 'outbound',
      callOutcome: 'connected',
    });
    const banker = client(harness, BANKER);
    const body = await (await banker.get(`/prospecting/${list.id}`)).text();
    for (const name of ['Ann Alpha', 'Bob Beta', 'Delta Bakery LLC']) {
      assert.match(body, new RegExp(name));
    }
    assert.match(body, /Never/);
    const filtered = await (await banker.get(`/prospecting/${list.id}?days=7`)).text();
    assert.doesNotMatch(filtered, /Ann Alpha/);
    assert.match(filtered, /Bob Beta/);
    const csv = await banker.get(`/prospecting/${list.id}/csv?days=7`);
    assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
    const text = await csv.text();
    assert.match(text, /^Name,Type,Status/);
    assert.doesNotMatch(text, /Ann Alpha/);
    assert.equal((await client(harness, OTHER_BANKER).get(`/prospecting/${list.id}`)).status, 403);
    const analyst = await (await client(harness, ANALYST).get(`/prospecting/${list.id}`)).text();
    assert.match(analyst, /Ann Alpha/);
    assert.doesNotMatch(analyst, /Follow-up and note/);
  } finally {
    harness.server.close();
  }
});

test('entry forms change status, follow-up and note', async () => {
  const harness = await start();
  try {
    const { list, entries } = setup(harness);
    const banker = client(harness, BANKER);
    const base = `/prospecting/${list.id}/entries`;
    const status = [['status', 'contacted']] as [string, string][];
    const versioned = (rest: [string, string][]): [string, string][] => [
      ...rest,
      ['expectedVersion', '1'],
    ];
    assert.equal(
      (await banker.post(`${base}/${entries[0]}/status`, versioned(status))).status,
      303,
    );
    const date = addDays(configuredToday(), 4);
    await banker.post(`${base}/${entries[0]}/follow-up`, [
      ['date', date],
      ['expectedVersion', '2'],
    ]);
    await banker.post(`${base}/${entries[0]}/note`, [
      ['note', 'Asked for rates'],
      ['expectedVersion', '3'],
    ]);
    const row = harness.db
      .prepare('SELECT * FROM prospect_entries WHERE id = ?')
      .get(entries[0]) as {
      status: string;
      next_follow_up: string;
      note: string;
    };
    assert.deepEqual(
      [row.status, row.next_follow_up, row.note],
      ['contacted', date, 'Asked for rates'],
    );
    assert.equal(
      (harness.db.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n,
      1,
    );
  } finally {
    harness.server.close();
  }
});

test('a converted company entry offers a deal; removing and wrong lists are handled', async () => {
  const harness = await start();
  try {
    const { list, entries, company } = setup(harness);
    const banker = client(harness, BANKER);
    const base = `/prospecting/${list.id}/entries`;
    const versioned = (rest: [string, string][]): [string, string][] => [
      ...rest,
      ['expectedVersion', '1'],
    ];
    const companyEntry = entries[3];
    await banker.post(`${base}/${companyEntry}/status`, [
      ['status', 'converted'],
      ['expectedVersion', '1'],
    ]);
    const page = await (await banker.get(`/prospecting/${list.id}`)).text();
    assert.match(page, new RegExp(`/deals/new\\?companyId=${company}`));
    assert.equal((await banker.post(`${base}/${entries[1]}/remove`, versioned([]))).status, 303);
    const other = run(harness.db, BANKER, 'prospectList.create', { name: 'Elsewhere' });
    const wrongList = await banker.post(`/prospecting/${other.id}/entries/${entries[2]}/note`, [
      ['note', 'x'],
    ]);
    assert.equal(wrongList.status, 404);
    const refused = await client(harness, OTHER_BANKER).post(`${base}/${entries[2]}/note`, [
      ['note', 'x'],
      ['expectedVersion', '1'],
    ]);
    assert.equal(refused.status, 403);
  } finally {
    harness.server.close();
  }
});

test('a converted contact entry offers a deal for the contact current company', async () => {
  const harness = await start();
  try {
    const { list, people, entries, company } = setup(harness);
    const now = new Date().toISOString();
    harness.db
      .prepare(
        `INSERT INTO company_contacts (id, company_id, contact_id, role, created_at, updated_at)
         VALUES (?, ?, ?, 'owner', ?, ?)`,
      )
      .run(crypto.randomUUID(), company, people[0], now, now);
    const banker = client(harness, BANKER);
    const page = async () => (await banker.get(`/prospecting/${list.id}`)).text();
    assert.doesNotMatch(await page(), /Create a deal/);
    await banker.post(`/prospecting/${list.id}/entries/${entries[0]}/status`, [
      ['status', 'converted'],
      ['expectedVersion', '1'],
    ]);
    assert.match(await page(), new RegExp(`/deals/new\\?companyId=${company}`));
  } finally {
    harness.server.close();
  }
});

test('bulk add from the contacts and companies lists, and from a record page', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const list = run(db, BANKER, 'prospectList.create', { name: 'Targets' });
    const people = ['Una One', 'Vic Two', 'Wes Three'].map((name) => addContact(db, name));
    const company = addCompany(db, 'Epsilon Foods LLC');
    const banker = client(harness, BANKER);
    const contacts = await (await banker.get('/contacts')).text();
    assert.match(contacts, /Add to prospect list/);
    assert.match(contacts, new RegExp(`name="contactId" value="${people[0]}"`));
    const bulk = await banker.post('/prospecting/add', [
      ['listId', list.id],
      ['contactId', people[0] as string],
      ['contactId', people[1] as string],
    ]);
    assert.equal(bulk.status, 303);
    assert.equal(bulk.headers.get('location'), `/prospecting/${list.id}?saved=listed`);
    const count = () =>
      (db.prepare('SELECT count(*) AS n FROM prospect_entries').get() as { n: number }).n;
    assert.equal(count(), 2);
    const none = await banker.post('/prospecting/add', [['contactId', people[2] as string]]);
    assert.equal(none.status, 400);
    const companies = await (await banker.get('/companies')).text();
    assert.match(companies, new RegExp(`name="companyId" value="${company}"`));
    const fromRecord = await banker.post('/prospecting/add', [
      ['listId', list.id],
      ['companyId', company],
      ['returnTo', `/companies/${company}`],
    ]);
    assert.equal(fromRecord.headers.get('location'), `/companies/${company}?saved=listed`);
    const outside = await banker.post('/prospecting/add', [
      ['listId', list.id],
      ['contactId', people[2] as string],
      ['returnTo', 'https://evil.test/'],
    ]);
    assert.equal(outside.headers.get('location'), `/prospecting/${list.id}?saved=listed`);
    assert.equal(count(), 4);
    const analyst = await (await client(harness, ANALYST).get('/contacts')).text();
    assert.doesNotMatch(analyst, /Add to prospect list/);
    assert.equal(
      (await client(harness, ANALYST).post('/prospecting/add', [['listId', list.id]])).status,
      403,
    );
  } finally {
    harness.server.close();
  }
});

test('record pages show the Prospecting panel, and the lists filter by last contact', async () => {
  const harness = await start();
  try {
    const { people, company, list } = setup(harness);
    const banker = client(harness, BANKER);
    const contact = await (await banker.get(`/contacts/${people[0]}`)).text();
    assert.match(contact, /Prospecting/);
    assert.match(contact, /Brokers to reach/);
    const fresh = addContact(harness.db, 'Zed Fresh');
    const empty = await (await banker.get(`/contacts/${fresh}`)).text();
    assert.match(empty, /Not on a prospect list/);
    assert.match(empty, /Add to a prospect list/);
    assert.match(await (await banker.get(`/companies/${company}`)).text(), /Brokers to reach/);
    run(harness.db, BANKER, 'activity.log', {
      kind: 'call',
      subject: 'Call',
      occurredAt: `${addDays(configuredToday(), -2)}T15:00`,
      contactId: people[0],
      direction: 'outbound',
      callOutcome: 'connected',
    });
    const filtered = await (await banker.get('/contacts?days=30')).text();
    // The list itself, not the New menu's Recent links (Ann Alpha's page was opened above).
    assert.doesNotMatch(filtered.slice(filtered.indexOf('<main')), /Ann Alpha/);
    assert.match(filtered, /Bob Beta/);
    const companies = await (await banker.get('/companies?days=30')).text();
    assert.match(companies, /Delta Bakery LLC/);
    assert.match(
      await (await banker.get(`/prospecting/${list.id}?due=week&role=cfo&type=llc`)).text(),
      /No entries match/,
    );
  } finally {
    harness.server.close();
  }
});

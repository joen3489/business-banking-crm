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
import { enrollPreviewPage } from '../src/http/pages/sequence-enroll.ts';
import { prospectingTodaySection, prospectsDueSection } from '../src/http/pages/prospect-today.ts';
import { addCompany, addContact } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';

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

function companyEntry(db: DatabaseSync, name = 'Delta Bakery LLC') {
  const list = run(db, BANKER, 'prospectList.create', { name: 'Finds' });
  const company = addCompany(db, name);
  const added = run(db, BANKER, 'prospectEntry.add', {
    listId: list.id,
    companyIds: [company],
  }) as unknown as { id: string };
  return { list, company, entry: added.id };
}

test('restoring a list: owner and managers can, others and analysts cannot', () => {
  const db = freshDatabase();
  const list = run(db, BANKER, 'prospectList.create', { name: 'Old leads' });
  assert.equal(
    statusOf(() => run(db, BANKER, 'prospectList.restore', { id: list.id }, 1)),
    409,
  );
  run(db, BANKER, 'prospectList.archive', { id: list.id }, 1);
  assert.equal(
    statusOf(() => run(db, ANALYST, 'prospectList.restore', { id: list.id }, 2)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'prospectList.restore', { id: list.id }, 2)),
    403,
  );
  run(db, MANAGER, 'prospectList.restore', { id: list.id }, 2);
  const row = db.prepare('SELECT archived_at FROM prospect_lists WHERE id = ?').get(list.id) as {
    archived_at: string | null;
  };
  assert.equal(row.archived_at, null);
  run(db, BANKER, 'prospectEntry.add', { listId: list.id, contactIds: [addContact(db, 'Late')] });
});

test('adding a contact to a company-only entry converts the entry', () => {
  const db = freshDatabase();
  const { company, entry } = companyEntry(db);
  const input = { id: entry, firstName: 'Dana', lastName: 'Delta', email: 'dana@delta.test' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'prospectEntry.addContact', input, 1)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'prospectEntry.addContact', input, 1)),
    403,
  );
  run(db, BANKER, 'prospectEntry.addContact', input, 1);
  const row = db.prepare('SELECT * FROM prospect_entries WHERE id = ?').get(entry) as {
    contact_id: string;
    company_id: string | null;
    version: number;
  };
  assert.equal(row.company_id, null);
  assert.equal(row.version, 2);
  const link = db
    .prepare('SELECT 1 FROM company_contacts WHERE contact_id = ? AND company_id = ?')
    .get(row.contact_id, company);
  assert.ok(link);
  assert.equal(
    statusOf(() => run(db, BANKER, 'prospectEntry.addContact', { ...input, id: entry }, 2)),
    409,
  );
});

test('the index lists archived lists with Restore; the list page shows No contact yet', async () => {
  const harness = await start();
  try {
    const { list, entry } = companyEntry(harness.db);
    const old = run(harness.db, BANKER, 'prospectList.create', { name: 'Archived leads' });
    run(harness.db, BANKER, 'prospectList.archive', { id: old.id }, 1);
    const banker = client(harness, BANKER);
    const active = await (await banker.get('/prospecting')).text();
    assert.doesNotMatch(active, /Archived leads/);
    const archived = await (await banker.get('/prospecting?archived=1')).text();
    assert.match(archived, /Archived leads/);
    assert.match(archived, /Restore/);
    assert.equal(
      (await banker.post(`/prospecting/${old.id}/restore`, [['expectedVersion', '2']])).status,
      303,
    );
    assert.match(await (await banker.get('/prospecting')).text(), /Archived leads/);
    const body = await (await banker.get(`/prospecting/${list.id}`)).text();
    assert.match(body, /No contact yet/);
    const post = await banker.post(`/prospecting/${list.id}/entries/${entry}/contact`, [
      ['firstName', 'Dana'],
      ['lastName', 'Delta'],
      ['role', 'owner'],
      ['expectedVersion', '1'],
    ]);
    assert.equal(post.status, 303);
    const after = await (await banker.get(`/prospecting/${list.id}`)).text();
    assert.match(after, /Dana Delta/);
    assert.doesNotMatch(after, /No contact yet/);
  } finally {
    harness.server.close();
  }
});

test('Today counts due, contacted and converted entries and links to the filtered list', () => {
  const db = freshDatabase();
  const list = run(db, BANKER, 'prospectList.create', { name: 'Mine' });
  const people = ['A', 'B', 'C'].map((name) => addContact(db, `Pat ${name}`));
  const added = run(db, BANKER, 'prospectEntry.add', {
    listId: list.id,
    contactIds: people,
  }) as unknown as { ids: string[] };
  const today = configuredToday();
  run(db, BANKER, 'prospectEntry.setFollowUp', { id: added.ids[0], date: today }, 1);
  run(db, BANKER, 'prospectEntry.setStatus', { id: added.ids[2], status: 'converted' }, 1);
  run(db, BANKER, 'activity.log', {
    kind: 'call',
    occurredAt: `${addDays(today, -2)}T15:00`,
    subject: 'Call',
    contactId: people[1],
    direction: 'outbound',
    callOutcome: 'connected',
  });
  const due = String(prospectsDueSection(db, BANKER, today));
  assert.match(due, /Prospects to contact today \(1\)/);
  assert.match(due, />1 to contact today</);
  assert.match(due, new RegExp(`/prospecting/${list.id}\\?due=today`));
  assert.equal(prospectsDueSection(db, OTHER_BANKER, today), '');
  const line = String(prospectingTodaySection(db, BANKER, today));
  assert.match(line, /1 contacted this week/);
  assert.match(line, /1 converted this month/);
  assert.match(line, new RegExp(`/prospecting/${list.id}\\?show=contacted-week`));
  assert.equal(prospectingTodaySection(db, OTHER_BANKER, today), '');
});

test('a sequence preview skips company-only entries with the reason no contact', () => {
  const db = freshDatabase();
  const { company } = companyEntry(db);
  const body = String(
    enrollPreviewPage(db, BANKER, {
      sequenceId: crypto.randomUUID(),
      sequenceName: 'Intro',
      contactIds: [],
      dealId: '',
      companyId: '',
      noContact: [{ companyId: company, name: 'Delta Bakery LLC' }],
      senderProblem: null,
    }),
  );
  assert.match(body, /Delta Bakery LLC/);
  assert.match(body, /Skipped: no contact/);
});

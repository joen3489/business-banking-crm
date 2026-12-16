import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { createApp } from '../src/http/app.ts';
import { activityPage } from '../src/http/pages/activity.ts';
import { dealTasksPanel } from '../src/http/pages/task-panels.ts';
import { taskPage } from '../src/http/pages/task-record.ts';
import { addCompany, addContact } from './deal-helpers.ts';
import { BANKER, freshDatabase, run } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';

type Harness = { db: DatabaseSync; server: Server; base: string };

async function start(db: DatabaseSync): Promise<Harness> {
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

function pipelineId(db: DatabaseSync): string {
  return (db.prepare("SELECT id FROM pipelines WHERE key = 'commercial'").get() as { id: string })
    .id;
}

/** A company, a person with a phone and email, and a deal with that person as primary contact. */
function world() {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Tallgrass Farm Supply');
  const contactId = run(db, BANKER, 'contact.create', {
    firstName: 'Mei',
    lastName: 'Tanaka',
    title: 'Owner',
    email: 'mei@tallgrass.example',
    phone: '(555) 010-2030',
  }).id;
  const dealId = run(db, BANKER, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name: 'Tallgrass equipment',
    requestedAmountCents: 100_000_00,
    primaryContactId: contactId,
  }).id;
  return { db, companyId, contactId, dealId };
}

test('the task page labels its links and names the deal primary contact with tel and mailto', () => {
  const { db, companyId, dealId } = world();
  const taskId = run(db, BANKER, 'task.create', { title: 'Call Mei', dealId, companyId }).id;
  const page = String(taskPage(db, BANKER, taskId));
  assert.match(page, /Deal: Tallgrass equipment/);
  assert.match(page, /Company: Tallgrass Farm Supply/);
  assert.match(page, /Who to contact/);
  assert.match(page, /Mei Tanaka/);
  assert.match(page, /href="tel:5550102030"/);
  assert.match(page, /href="mailto:mei@tallgrass.example"/);
  const back = encodeURIComponent(`/tasks/${taskId}`);
  assert.ok(page.includes(`/deals/${dealId}?add=log-call&returnTo=${back}#log-call`));
  assert.match(page, /Log a call/);
  assert.match(page, new RegExp(`/contacts/[^"?]+/email\\?returnTo=${back}`));
});

test('an archived contact is never offered as the person to call', () => {
  const { db, contactId } = world();
  db.prepare("UPDATE contacts SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(
    contactId,
  );
  const taskId = run(db, BANKER, 'task.create', { title: 'Call', contactId }).id;
  const page = String(taskPage(db, BANKER, taskId));
  assert.doesNotMatch(page, /Who to contact/);
  assert.doesNotMatch(page, /tel:/);
});

test('an overdue task shows its pill and a Snooze control; Snooze confirms', async () => {
  const { db, contactId } = world();
  const due = addDays(configuredToday(), -3);
  const taskId = run(db, BANKER, 'task.create', { title: 'Late call', contactId, dueOn: due }).id;
  const page = String(taskPage(db, BANKER, taskId));
  assert.match(page, /3 days overdue/);
  assert.match(page, new RegExp(`action="/tasks/${taskId}/snooze"`));
  const harness = await start(db);
  try {
    const banker = client(harness, BANKER);
    const fields = { until: 'tomorrow', expectedVersion: '1', _page: `/tasks/${taskId}` };
    const snoozed = await banker.post(`/tasks/${taskId}/snooze`, fields);
    assert.equal(snoozed.headers.get('location'), `/tasks/${taskId}?saved=snoozed`);
    const after = await (await banker.get(`/tasks/${taskId}?saved=snoozed`)).text();
    assert.match(after, /Task snoozed\./);
    assert.doesNotMatch(after, /overdue/);
  } finally {
    harness.server.close();
  }
});

test('Done returns to a safe returnTo, and ignores an outside one', async () => {
  const { db, dealId } = world();
  const first = run(db, BANKER, 'task.create', { title: 'One', dealId }).id;
  const second = run(db, BANKER, 'task.create', { title: 'Two', dealId }).id;
  const harness = await start(db);
  try {
    const banker = client(harness, BANKER);
    const page = `/tasks/${first}?returnTo=${encodeURIComponent(`/deals/${dealId}`)}`;
    const done = await banker.post(`/tasks/${first}/complete`, {
      expectedVersion: '1',
      _page: page,
    });
    assert.equal(done.headers.get('location'), `/deals/${dealId}?saved=taskdone`);
    const notice = await (await banker.get(`/deals/${dealId}?saved=taskdone`)).text();
    assert.match(notice, /Task marked done\./);
    const outside = await banker.post(`/tasks/${second}/complete`, {
      expectedVersion: '1',
      _page: `/tasks/${second}?returnTo=${encodeURIComponent('//evil.example/x')}`,
    });
    assert.equal(
      outside.headers.get('location'),
      `/tasks/${second}?returnTo=${encodeURIComponent('//evil.example/x')}`,
    );
  } finally {
    harness.server.close();
  }
});

test('a call logged from a task returns to the task with Saved', async () => {
  const { db, dealId } = world();
  const taskId = run(db, BANKER, 'task.create', { title: 'Call', dealId }).id;
  const harness = await start(db);
  try {
    const back = encodeURIComponent(`/tasks/${taskId}`);
    const logged = await client(harness, BANKER).post('/activities/log/call', {
      dealId,
      subject: 'Spoke with Mei',
      _page: `/deals/${dealId}?add=log-call&returnTo=${back}`,
    });
    assert.equal(logged.headers.get('location'), `/tasks/${taskId}?saved=log`);
  } finally {
    harness.server.close();
  }
});

test('a prospect list follow-up says where it came from', () => {
  const db = freshDatabase();
  const list = run(db, BANKER, 'prospectList.create', { name: 'Brokers to reach' });
  const contact = addContact(db, 'Pat Baker');
  const entry = run(db, BANKER, 'prospectEntry.add', { listId: list.id, contactIds: [contact] });
  const date = addDays(configuredToday(), 5);
  run(db, BANKER, 'prospectEntry.setFollowUp', { id: entry.id, date }, 1);
  const task = db.prepare('SELECT id FROM tasks').get() as { id: string };
  const page = String(taskPage(db, BANKER, task.id));
  assert.match(page, /From: <a href="\/prospecting\/[^"]+">Prospect list: Brokers to reach<\/a>/);
});

test('a record page task table leaves out itself and an empty Priority column', () => {
  const { db, companyId, dealId } = world();
  run(db, BANKER, 'task.create', { title: 'Plain', dealId, companyId });
  const plain = String(dealTasksPanel(db, BANKER, dealId));
  assert.doesNotMatch(plain, /Deal: Tallgrass equipment/);
  assert.match(plain, /Company: Tallgrass Farm Supply/);
  assert.doesNotMatch(plain, /<th[^>]*>Priority/);
  assert.match(plain, new RegExp(`returnTo=${encodeURIComponent(`/deals/${dealId}`)}`));
  run(db, BANKER, 'task.create', { title: 'Urgent', dealId, priority: 'high' });
  assert.match(String(dealTasksPanel(db, BANKER, dealId)), /<th[^>]*>Priority/);
});

test('the activity page leads Activities / its deal, and offers a prefilled follow-up', () => {
  const { db, companyId, dealId } = world();
  const id = run(db, BANKER, 'activity.log', {
    kind: 'note',
    subject: 'Met at the trade show',
    dealId,
  }).id;
  const page = String(activityPage(db, BANKER, id));
  assert.match(page, /<title>Activity · Met at the trade show/);
  assert.match(
    page,
    /<a href="\/activities">Activities<\/a> \/ <a href="\/deals\/[^"]+">Tallgrass equipment<\/a>/,
  );
  const link = /href="(\/tasks\/new\?[^"]+)"/.exec(page)?.[1]?.replaceAll('&amp;', '&') ?? '';
  const query = new URL(link, 'http://local').searchParams;
  assert.equal(query.get('title'), 'Follow up: Met at the trade show');
  assert.equal(query.get('dealId'), dealId);
  assert.equal(query.get('companyId'), companyId);
  assert.equal(query.get('returnTo'), `/activities/${id}`);
});

test('a follow-up created from an activity returns to it with Task added', async () => {
  const { db, dealId } = world();
  const id = run(db, BANKER, 'activity.log', { kind: 'note', subject: 'Note', dealId }).id;
  const harness = await start(db);
  try {
    const created = await client(harness, BANKER).post('/tasks', {
      title: 'Follow up: Note',
      dealId,
      _page: `/tasks/new?dealId=${dealId}&returnTo=${encodeURIComponent(`/activities/${id}`)}`,
    });
    assert.equal(created.headers.get('location'), `/activities/${id}?saved=task`);
  } finally {
    harness.server.close();
  }
});

test('sight: a hidden deal never names its person, its crumb or its link', () => {
  const fixture = buildTeams();
  const { db, actors, deals, companyId } = fixture;
  const secret = run(db, actors.eastBanker, 'contact.create', {
    firstName: 'Secret',
    lastName: 'Borrower',
    phone: '555-999-0000',
  }).id;
  db.prepare('UPDATE deals SET primary_contact_id = ? WHERE id = ?').run(secret, deals.east);
  const taskId = run(db, actors.northBanker, 'task.create', { title: 'North call', companyId }).id;
  db.prepare('UPDATE tasks SET deal_id = ? WHERE id = ?').run(deals.east, taskId);
  const page = String(taskPage(db, actors.northBanker, taskId));
  assert.doesNotMatch(page, /Secret Borrower|555-999-0000|East deal/);
  assert.equal(page.includes(deals.east), false);
  const note = run(db, actors.northBanker, 'activity.log', {
    kind: 'note',
    subject: 'Shared thread',
    companyId,
  }).id;
  db.prepare(
    `INSERT INTO activity_links (id, activity_id, deal_id, link_source, created_by, created_at)
     VALUES ('link-east', ?, ?, 'participant', 'test', '2026-12-09T00:00:00.000Z')`,
  ).run(note, deals.east);
  // As a shared mailbox email would be: still North's, with a link to the East deal.
  db.prepare('UPDATE activities SET unit_id = ? WHERE id = ?').run(fixture.units.north, note);
  const activity = String(activityPage(db, actors.northBanker, note));
  assert.doesNotMatch(activity, /East deal/);
  assert.equal(activity.includes(deals.east), false);
  assert.match(activity, /<a href="\/activities">Activities<\/a> \/ <a href="\/companies\//);
});

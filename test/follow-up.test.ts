import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { configuredToday } from '../src/dates.ts';
import { followUpDue, nextBusinessDay } from '../src/domain/follow-up.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { createApp } from '../src/http/app.ts';
import { todaySections } from '../src/http/pages/panels.ts';
import { ANALYST, BANKER, OTHER_BANKER, count, freshDatabase, run, statusOf } from './helpers.ts';
import { addCompany, addContact } from './loan-fixtures.ts';

function seed() {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme Fabrication');
  const contact = addContact(db, 'Pat Baker');
  const pipeline = db.prepare('SELECT id FROM pipelines WHERE key = ?').get('commercial') as {
    id: string;
  };
  const deal = run(db, BANKER, 'deal.create', {
    companyId: company,
    pipelineId: pipeline.id,
    product: 'term_loan',
    name: 'Acme equipment',
    ownerId: BANKER.id,
    primaryContactId: contact,
  }).id;
  return { db, company, contact, deal };
}

type TaskRow = { id: string; title: string; due_on: string; owner_id: string; status: string };

const tasksOf = (db: DatabaseSync) =>
  db.prepare('SELECT * FROM tasks ORDER BY created_at, id').all() as TaskRow[];

async function get(db: DatabaseSync, actor: Actor, path: string) {
  const token = createSession(db, actor.id);
  const server: Server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { cookie: `crm_session=${token}` },
    });
    return { status: response.status, body: await response.text() };
  } finally {
    server.close();
  }
}

test('weekend due dates roll to the next Monday', () => {
  assert.equal(nextBusinessDay('2026-12-11'), '2026-12-11');
  assert.equal(nextBusinessDay('2026-12-12'), '2026-12-14');
  assert.equal(nextBusinessDay('2026-12-13'), '2026-12-14');
  // Wednesday + 3 days is Saturday; Monday + 3 days is Thursday.
  assert.equal(followUpDue('in_3_days', '2026-12-09'), '2026-12-14');
  assert.equal(followUpDue('in_3_days', '2026-12-07'), '2026-12-10');
  assert.equal(followUpDue('tomorrow', '2026-12-11'), '2026-12-14');
  assert.equal(followUpDue('next_week', '2026-12-09'), '2026-12-16');
  assert.equal(followUpDue('in_2_weeks', '2026-12-09'), '2026-12-23');
});

test('logging with a follow-up creates the activity and a linked task in one receipt', () => {
  const { db, deal, company } = seed();
  const receipts = count(db, 'receipts');
  const logged = run(db, BANKER, 'activity.log', {
    kind: 'call',
    subject: 'Rate quote',
    dealId: deal,
    followUpWhen: 'next_week',
  });
  assert.equal(count(db, 'receipts'), receipts + 1);
  const [created] = tasksOf(db);
  assert.equal(created!.title, 'Follow up: Rate quote');
  assert.equal(created!.owner_id, BANKER.id);
  assert.equal(created!.due_on, followUpDue('next_week', configuredToday()));
  const links = db.prepare('SELECT * FROM tasks WHERE id = ?').get(created!.id) as {
    deal_id: string;
    company_id: string;
  };
  assert.equal(links.deal_id, deal);
  assert.equal(links.company_id, company);
  const audited = db
    .prepare("SELECT record_type FROM audit_log WHERE record_type IN ('activity', 'task')")
    .all() as { record_type: string }[];
  assert.ok(audited.some((row) => row.record_type === 'task'));
  assert.ok(logged.id);
});

test('a custom follow-up needs a date and a failed task rolls the log back', () => {
  const { db, deal } = seed();
  const input = { kind: 'note', subject: 'Hi', dealId: deal, followUpWhen: 'custom' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'activity.log', input)),
    400,
  );
  assert.equal(count(db, 'activities'), 0);
  run(db, BANKER, 'activity.log', {
    ...input,
    followUpDate: '2026-12-30',
    followUpTitle: 'Call back',
  });
  assert.deepEqual(
    tasksOf(db).map((row) => [row.title, row.due_on]),
    [['Call back', '2026-12-30']],
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'activity.log', {
        ...input,
        followUpDate: '2026-12-30',
        companyId: undefined,
        dealId: undefined,
      }),
    ),
    400,
  );
});

test('logging can finish the primary contact follow-up in the same write', async () => {
  const { db, deal, contact } = seed();
  const prior = run(db, BANKER, 'task.create', {
    title: 'Chase documents',
    type: 'follow_up',
    contactId: contact,
    dueOn: configuredToday(),
  }).id;
  const page = await get(db, BANKER, `/deals/${deal}`);
  assert.match(page.body, /name="completeTaskId"\s+value="[^"]+"\s+checked/);
  assert.match(page.body, /Mark done: Chase documents/);
  run(db, BANKER, 'activity.log', {
    kind: 'call',
    subject: 'Got them',
    dealId: deal,
    completeTaskIds: [prior],
  });
  assert.equal(tasksOf(db)[0]!.status, 'done');
  assert.equal(count(db, 'tasks'), 1);
  const other = (await get(db, OTHER_BANKER, `/deals/${deal}`)).body;
  assert.doesNotMatch(other, /Mark done: /);
});

test('snooze moves the due date to tomorrow or next week, business days only', () => {
  const { db } = seed();
  const made = run(db, BANKER, 'task.create', { title: 'Later', dueOn: '2026-12-01' });
  const id = made.id;
  run(db, BANKER, 'task.snooze', { id, until: 'tomorrow' }, 1);
  assert.equal(tasksOf(db)[0]!.due_on, followUpDue('tomorrow', configuredToday()));
  run(db, BANKER, 'task.snooze', { id, until: 'next_week' }, 2);
  assert.equal(tasksOf(db)[0]!.due_on, followUpDue('next_week', configuredToday()));
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'task.snooze', { id, until: 'tomorrow' }, 3)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'task.snooze', { id, until: 'someday' }, 3)),
    400,
  );
});

test('Today lists Overdue, Due today, deals, Upcoming and Key dates with counts', async () => {
  const { db } = seed();
  const today = configuredToday();
  run(db, BANKER, 'task.create', { title: 'Newer late', dueOn: addDays(today, -1) });
  run(db, BANKER, 'task.create', { title: 'Oldest late', dueOn: addDays(today, -5) });
  run(db, BANKER, 'task.create', { title: 'Now chore', dueOn: today });
  run(db, BANKER, 'task.create', { title: 'Soon chore', dueOn: addDays(today, 3) });
  run(db, BANKER, 'task.create', { title: 'Far chore', dueOn: addDays(today, 30) });
  run(db, OTHER_BANKER, 'task.create', { title: 'Secret chore', dueOn: addDays(today, -2) });
  assert.equal(todaySections.length, 22);
  const body = (await get(db, BANKER, '/')).body;
  const order = ['Overdue (2)', 'Due today (1)', 'Upcoming this week (1)', 'Key dates:'].map(
    (text) => body.indexOf(text),
  );
  assert.ok(
    order.every((at) => at >= 0),
    String(order),
  );
  assert.deepEqual(
    order,
    [...order].sort((left, right) => left - right),
  );
  assert.ok(body.indexOf('Oldest late') < body.indexOf('Newer late'));
  assert.ok(body.indexOf('Overdue (2)') < body.indexOf('Stuck'));
  assert.ok(body.indexOf('Stuck') < body.indexOf('Upcoming this week'));
  assert.match(body, /Snooze<\/button>/);
  assert.match(body, /value="next_week"/);
  assert.doesNotMatch(body, /Secret chore|Far chore/);
});

test('Today shows one-line rows when sections are empty; an analyst gets the report desk instead', async () => {
  const { db } = seed();
  const banker = (await get(db, BANKER, '/')).body;
  assert.match(banker, /Overdue: nothing is overdue/);
  assert.match(banker, /Due today: nothing is due today/);
  assert.match(banker, /Upcoming this week: nothing/);
  const body = (await get(db, ANALYST, '/')).body;
  assert.match(body, /Data quality/);
  assert.match(body, /Saved reports/);
  assert.doesNotMatch(body, /nothing is overdue|nothing is due today|Upcoming this week/);
  assert.doesNotMatch(body, /Snooze<\/button>/);
});

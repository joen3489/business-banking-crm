import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { entryFilters, listEntries } from '../src/http/pages/prospect-data.ts';
import { addCompany, addContact } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run } from './helpers.ts';
import { statusOf } from './helpers.ts';

export function newList(db: DatabaseSync, name = 'Brokers', actor = BANKER) {
  return run(db, actor, 'prospectList.create', { name });
}

export function addEntries(
  db: DatabaseSync,
  listId: string,
  contactIds: string[],
  companyIds: string[] = [],
) {
  return run(db, BANKER, 'prospectEntry.add', { listId, contactIds, companyIds }) as unknown as {
    id: string;
    ids: string[];
    added: number;
    skipped: number;
  };
}

function version(db: DatabaseSync, table: string, id: string): number {
  return (db.prepare(`SELECT version FROM ${table} WHERE id = ?`).get(id) as { version: number })
    .version;
}

test('an entry is unique per list and many can be added at once', () => {
  const db = freshDatabase();
  const list = newList(db);
  const people = ['A', 'B', 'C'].map((name) => addContact(db, `Pat ${name}`));
  const company = addCompany(db, 'Acme Bakery LLC');
  const first = addEntries(db, list.id, people, [company]);
  assert.equal(first.added, 4);
  const again = addEntries(db, list.id, [people[0] as string, addContact(db, 'Pat D')]);
  assert.deepEqual([again.added, again.skipped], [1, 1]);
  assert.equal(
    statusOf(() => addEntries(db, list.id, [people[1] as string])),
    409,
  );
  const other = newList(db, 'Other list');
  assert.equal(addEntries(db, other.id, [people[0] as string]).added, 1);
  const rows = db.prepare('SELECT count(*) AS n FROM prospect_entries').get() as { n: number };
  assert.equal(rows.n, 6);
  assert.equal(
    statusOf(() => run(db, BANKER, 'prospectEntry.add', { listId: list.id })),
    400,
  );
});

test('the database refuses an entry with two targets or none', () => {
  const db = freshDatabase();
  const list = newList(db);
  const insert = (contact: string | null, company: string | null) =>
    db
      .prepare(
        `INSERT INTO prospect_entries (id, list_id, contact_id, company_id, added_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'x', 'now', 'now')`,
      )
      .run(crypto.randomUUID(), list.id, contact, company);
  assert.throws(() => insert(null, null));
  assert.throws(() => insert(addContact(db), addCompany(db)));
});

test('a follow-up date makes one task, and moving it updates the same task', () => {
  const db = freshDatabase();
  const list = newList(db);
  const contact = addContact(db, 'Pat Baker');
  const entry = addEntries(db, list.id, [contact]);
  const today = configuredToday();
  const date = addDays(today, 5);
  run(db, BANKER, 'prospectEntry.setFollowUp', { id: entry.id, date }, 1);
  const tasks = () =>
    db.prepare('SELECT * FROM tasks').all() as {
      id: string;
      due_on: string;
      status: string;
      owner_id: string;
      type: string;
      contact_id: string;
    }[];
  assert.equal(tasks().length, 1);
  const [task] = tasks();
  assert.equal(task?.due_on, date);
  assert.equal(task?.owner_id, BANKER.id);
  assert.equal(task?.type, 'follow_up');
  assert.equal(task?.contact_id, contact);
  const moved = addDays(today, 9);
  run(db, BANKER, 'prospectEntry.setFollowUp', { id: entry.id, date: moved }, 2);
  assert.equal(tasks().length, 1);
  assert.equal(tasks()[0]?.id, task?.id);
  assert.equal(tasks()[0]?.due_on, moved);
  run(db, BANKER, 'prospectEntry.setFollowUp', { id: entry.id, date: null }, 3);
  assert.equal(tasks()[0]?.status, 'cancelled');
  run(db, BANKER, 'prospectEntry.setFollowUp', { id: entry.id, date }, 4);
  assert.equal(tasks().length, 2);
  const audited = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'prospectEntry.setFollowUp'")
    .get() as { n: number };
  assert.ok(audited.n >= 6);
});

test('a finished follow-up task is replaced, and removing an entry cancels its task', () => {
  const db = freshDatabase();
  const list = newList(db);
  const entry = addEntries(db, list.id, [addContact(db)]);
  const date = addDays(configuredToday(), 3);
  run(db, BANKER, 'prospectEntry.setFollowUp', { id: entry.id, date }, 1);
  const first = db.prepare('SELECT id FROM tasks').get() as { id: string };
  run(db, BANKER, 'task.complete', { id: first.id }, 1);
  run(db, BANKER, 'prospectEntry.setFollowUp', { id: entry.id, date: addDays(date, 2) }, 2);
  assert.equal((db.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n, 2);
  run(db, BANKER, 'prospectEntry.remove', { id: entry.id }, 3);
  const open = db.prepare("SELECT count(*) AS n FROM tasks WHERE status = 'open'").get();
  assert.equal((open as { n: number }).n, 0);
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM prospect_entries').get() as { n: number }).n,
    0,
  );
});

test('status comes from the choice list and obeys the archived-value rule', () => {
  const db = freshDatabase();
  const list = newList(db);
  const [one, two] = [addContact(db, 'Ann One'), addContact(db, 'Bob Two')];
  const entries = addEntries(db, list.id, [one as string, two as string]).ids;
  const [first, second] = entries as [string, string];
  assert.equal(
    statusOf(() => run(db, BANKER, 'prospectEntry.setStatus', { id: first, status: 'nope' }, 1)),
    400,
  );
  run(db, BANKER, 'prospectEntry.setStatus', { id: first, status: 'researching' }, 1);
  const choice = db
    .prepare(
      "SELECT id FROM choice_values WHERE list = 'prospect_status' AND value = 'researching'",
    )
    .get() as { id: string };
  run(db, ADMIN, 'choice.archive', { id: choice.id }, 1);
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'prospectEntry.setStatus', { id: second, status: 'researching' }, 1),
    ),
    400,
  );
  assert.equal(
    run(db, BANKER, 'prospectEntry.setStatus', { id: first, status: 'researching' }, 2).version,
    3,
  );
  const locked = db
    .prepare("SELECT id FROM choice_values WHERE list = 'prospect_status' AND value = 'converted'")
    .get() as { id: string };
  assert.equal(
    statusOf(() => run(db, ADMIN, 'choice.archive', { id: locked.id }, 1)),
    409,
  );
});

test('analysts are refused every prospecting command', () => {
  const db = freshDatabase();
  const list = newList(db);
  const entry = addEntries(db, list.id, [addContact(db)]);
  const attempts: [string, Record<string, unknown>, number?][] = [
    ['prospectList.create', { name: 'x' }],
    ['prospectList.rename', { id: list.id, name: 'y' }, 1],
    ['prospectList.archive', { id: list.id }, 1],
    ['prospectEntry.add', { listId: list.id, contactIds: [addContact(db, 'Z')] }],
    ['prospectEntry.setStatus', { id: entry.id, status: 'contacted' }, 1],
    ['prospectEntry.setFollowUp', { id: entry.id, date: '2026-12-31' }, 1],
    ['prospectEntry.note', { id: entry.id, note: 'x' }, 1],
    ['prospectEntry.remove', { id: entry.id }, 1],
  ];
  for (const [command, input, expected] of attempts) {
    assert.equal(
      statusOf(() => run(db, ANALYST, command, input, expected)),
      403,
      command,
    );
  }
});

test("a banker cannot change another banker's list; a manager can", () => {
  const db = freshDatabase();
  const list = newList(db, 'Mine', BANKER);
  const entry = addEntries(db, list.id, [addContact(db)]);
  assert.equal(
    statusOf(() =>
      run(db, OTHER_BANKER, 'prospectList.rename', { id: list.id, name: 'Stolen' }, 1),
    ),
    403,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'prospectList.archive', { id: list.id }, 1)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'prospectEntry.note', { id: entry.id, note: 'x' }, 1)),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, OTHER_BANKER, 'prospectList.create', { name: 'For them', ownerId: BANKER.id }),
    ),
    403,
  );
  assert.equal(
    run(db, MANAGER, 'prospectList.rename', { id: list.id, name: 'Renamed' }, 1).version,
    2,
  );
  assert.equal(
    run(db, BANKER, 'prospectList.rename', { id: list.id, name: 'Again' }, 2).version,
    3,
  );
  run(db, MANAGER, 'prospectList.archive', { id: list.id }, 3);
  assert.equal(
    statusOf(() => addEntries(db, list.id, [addContact(db, 'Late')])),
    409,
  );
  assert.equal(version(db, 'prospect_lists', list.id), 4);
});

function logCall(db: DatabaseSync, contactId: string, daysAgo: number, kind = 'call') {
  const occurredAt = `${addDays(configuredToday(), -daysAgo)}T15:00`;
  const extra = kind === 'call' ? { direction: 'outbound', callOutcome: 'connected' } : {};
  run(db, BANKER, 'activity.log', { kind, occurredAt, subject: 's', contactId, ...extra });
}

test('last contacted and the not-contacted filter, on the boundary', () => {
  const db = freshDatabase();
  const list = newList(db);
  const names = ['Exactly 30', 'Twenty nine', 'Never', 'Only a note', 'Recent'];
  const ids = names.map((name) => addContact(db, name));
  addEntries(db, list.id, ids);
  logCall(db, ids[0] as string, 30);
  logCall(db, ids[1] as string, 29);
  logCall(db, ids[3] as string, 90, 'note');
  logCall(db, ids[4] as string, 40);
  logCall(db, ids[4] as string, 2);
  const today = configuredToday();
  const found = (query: string) =>
    listEntries(db, list.id, entryFilters(new URLSearchParams(query)), today, SYSTEM_SIGHT).map(
      (e) => e.name,
    );
  assert.deepEqual(found('days=30').sort(), ['Exactly 30', 'Never', 'Only a note']);
  assert.deepEqual(found('days=7').sort(), ['Exactly 30', 'Never', 'Only a note', 'Twenty nine']);
  assert.deepEqual(found('days=90').sort(), ['Never', 'Only a note']);
  assert.equal(found('days=60').includes('Exactly 30'), false);
  const all = listEntries(db, list.id, entryFilters(new URLSearchParams()), today, SYSTEM_SIGHT);
  const recent = all.find((entry) => entry.name === 'Recent');
  assert.ok((recent?.last_contact ?? '') >= addDays(today, -3));
  assert.deepEqual(found('sort=last').slice(-1), ['Recent']);
});

test('follow-up filters and status filter', () => {
  const db = freshDatabase();
  const list = newList(db);
  const entries = addEntries(
    db,
    list.id,
    ['a', 'b', 'c'].map((n) => addContact(db, `P ${n}`)),
  ).ids;
  const today = configuredToday();
  const dates = [addDays(today, -1), addDays(today, 3), addDays(today, 20)];
  entries.forEach((id, index) => {
    run(db, BANKER, 'prospectEntry.setFollowUp', { id, date: dates[index] }, 1);
  });
  run(db, BANKER, 'prospectEntry.setStatus', { id: entries[2] as string, status: 'contacted' }, 2);
  const count = (query: string) =>
    listEntries(db, list.id, entryFilters(new URLSearchParams(query)), today, SYSTEM_SIGHT).length;
  assert.equal(count('due=overdue'), 1);
  assert.equal(count('due=week'), 1);
  assert.equal(count('status=contacted'), 1);
});

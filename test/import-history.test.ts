import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { timelineCard } from '../src/http/pages/timeline.ts';
import { activitiesPage } from '../src/http/pages/activity-list.ts';
import { activityPage } from '../src/http/pages/activity.ts';
import { loadSight } from '../src/auth/sight.ts';
import { visibleSql } from '../src/auth/scope.ts';
import type { Actor } from '../src/auth/actor.ts';
import { ADMIN, BANKER, count, freshDatabase, run, statusOf } from './helpers.ts';
import { importFile, tempCsv } from './import-fixtures.ts';
import { buildTeams } from './sight-harness.ts';

/** The three kinds of parent record a history file points at, imported and committed. */
function withParents(db: DatabaseSync = freshDatabase()): DatabaseSync {
  importFile(db, 'hubspot-companies.csv', 'companies', true);
  importFile(db, 'hubspot-contacts.csv', 'contacts', true);
  importFile(db, 'hubspot-deals.csv', 'deals', true);
  return db;
}

const ACTIVITY_HEAD = 'Record ID,Activity type,Activity date,Activity assigned to,Title,Notes,';
const ASSOCIATIONS = 'Associated Company IDs,Associated Contact IDs,Associated Deal IDs\n';

function activityFile(...lines: string[]): string {
  return tempCsv(`${ACTIVITY_HEAD}${ASSOCIATIONS}${lines.join('\n')}\n`);
}

test('twenty fictional activities keep their date, type and owner, and say where they came from', () => {
  const db = withParents();
  const result = importFile(db, 'hubspot-activities.csv', 'activities', true);
  assert.deepEqual(result.summary.errors, []);
  assert.equal(result.summary.created, 20);
  assert.equal(count(db, 'activities'), 20);
  const first = db
    .prepare("SELECT * FROM activities WHERE subject = 'Check-in call'")
    .get() as Record<string, string>;
  assert.equal(first?.kind, 'call');
  assert.equal(first?.origin, 'import');
  assert.equal(first?.occurred_at, '2024-03-04T19:30:00.000Z');
  assert.equal(first?.created_by, BANKER.id, 'the owner is the author');
  assert.ok(first?.source_record_id);
  const kinds = db.prepare('SELECT DISTINCT kind FROM activities ORDER BY kind').all();
  assert.deepEqual(
    kinds.map((row) => row.kind),
    ['call', 'email', 'meeting', 'note'],
  );
  const unknownOwner = db
    .prepare("SELECT created_by FROM activities WHERE subject = 'Quarterly review'")
    .get() as { created_by: string };
  assert.equal(unknownOwner.created_by, ADMIN.id, 'an owner who is not a user falls to the admin');
  assert.ok(result.summary.warnings.some((note) => /nobody@example.test/.test(note.message)));
});

test('an activity is linked to every company, contact and deal it names', () => {
  const db = withParents();
  importFile(db, 'hubspot-activities.csv', 'activities', true);
  const links = db
    .prepare(
      `SELECT count(company_id) AS companies, count(contact_id) AS contacts, count(deal_id) AS deals
       FROM activity_links WHERE activity_id = (SELECT id FROM activities WHERE subject = ?)`,
    )
    .get('Underwriting walkthrough') as Record<string, number>;
  assert.deepEqual({ ...links }, { companies: 1, contacts: 2, deals: 1 });
});

test('importing the same file again creates nothing, and undo covers it', () => {
  const db = withParents();
  const file = 'hubspot-activities.csv';
  const first = importFile(db, file, 'activities', true);
  const again = importFile(db, file, 'activities', true);
  assert.equal(again.summary.created, 0);
  assert.equal(again.summary.skippedAlreadyImported, 20);
  assert.equal(count(db, 'activities'), 20);
  run(db, ADMIN, 'import.undo', { batchId: first.batchId });
  const live = db.prepare('SELECT count(*) AS n FROM activities WHERE archived_at IS NULL').get();
  assert.equal(live?.n, 0);
  assert.equal(count(db, 'activities'), 20, 'archived, never deleted');
  const reload = importFile(db, file, 'activities', true);
  assert.equal(reload.summary.created, 20, 'the same file imports again after an undo');
});

test('a changed history row is reported and the activity already in the CRM is left alone', () => {
  const db = withParents();
  importFile(db, activityFile('1,NOTE,2025-01-02,,Kickoff,First text,101,,'), 'activities', true);
  const changed = importFile(
    db,
    activityFile('1,NOTE,2025-01-02,,Kickoff,Other text,101,,'),
    'activities',
    true,
  );
  assert.equal(changed.summary.created, 0);
  assert.match(changed.summary.warnings[0]?.message ?? '', /not rewritten/);
  const body = db.prepare('SELECT body FROM activities').get();
  assert.equal(body?.body, 'First text');
});

test('a row with no imported record to attach to is a row error', () => {
  const db = freshDatabase();
  const result = importFile(db, activityFile('1,NOTE,2025-01-02,,Orphan,Text,999,,'), 'activities');
  assert.equal(result.summary.errors.length, 1);
  assert.match(result.summary.errors[0]?.message ?? '', /import those first/);
});

const NUMBERS = [
  ['a Social Security number', 'Customer gave SSN 123-45-6789 on the call'],
  ['an account or routing number', 'Wire to routing number 021000021 and account 123456789012'],
];

for (const [what, text] of NUMBERS) {
  test(`a note holding ${what} is a row error and is never stored`, () => {
    const db = withParents();
    const file = activityFile(
      `1,NOTE,2025-01-02,,Fine note,Nothing sensitive here,101,,`,
      `2,NOTE,2025-01-03,,Bad note,"${text}",101,,`,
    );
    const dry = importFile(db, file, 'activities');
    assert.equal(dry.summary.errors.length, 1);
    assert.equal(dry.summary.errors[0]?.row, 3);
    assert.match(dry.summary.errors[0]?.message ?? '', /never stores it/);
    const commit = importFile(db, file, 'activities', true);
    assert.equal(commit.summary.errors.length, 1);
    assert.equal(count(db, 'activities'), 0, 'a file with an error keeps nothing');
    const digits = /123-45-6789|021000021|123456789012/;
    const dump = JSON.stringify({
      activities: db.prepare('SELECT * FROM activities').all(),
      sources: db.prepare('SELECT payload FROM source_records').all(),
      audit: db.prepare('SELECT after_json FROM audit_log').all(),
      batches: db.prepare('SELECT summary FROM import_batches').all(),
    });
    assert.doesNotMatch(dump, digits);
    for (const path of [commit.reportPath, commit.failedRowsPath ?? '']) {
      assert.doesNotMatch(readFileSync(path, 'utf8'), digits);
    }
    assert.match(readFileSync(commit.failedRowsPath ?? '', 'utf8'), /withheld/);
  });
}

test('a subject with a number in it is refused and not echoed onto the batch summary', () => {
  const db = withParents();
  const file = activityFile('1,NOTE,2025-01-02,,SSN 123-45-6789,Body,101,,');
  const result = importFile(db, file, 'activities');
  assert.equal(result.summary.errors.length, 1);
  assert.equal(result.summary.errors[0]?.name, '');
  assert.doesNotMatch(JSON.stringify(result.summary), /123-45-6789/);
});

test('tasks keep owner and due date, finish when completed, and are refused with a number in them', () => {
  const db = withParents();
  const result = importFile(db, 'hubspot-tasks.csv', 'tasks', true);
  assert.deepEqual(result.summary.errors, []);
  assert.equal(result.summary.created, 4);
  const task = db.prepare("SELECT * FROM tasks WHERE title = 'Call Pat about the quote'").get();
  assert.equal(task?.owner_id, BANKER.id);
  assert.equal(task?.due_on, '2026-12-18');
  assert.equal(task?.status, 'open');
  for (const link of ['deal_id', 'contact_id', 'company_id']) {
    assert.ok(task?.[link], link);
  }
  const done = db.prepare("SELECT status FROM tasks WHERE title = 'Send Birch the rate sheet'");
  assert.equal(done.get()?.status, 'done');
  const again = importFile(db, 'hubspot-tasks.csv', 'tasks', true);
  assert.equal(again.summary.skippedAlreadyImported, 4);
  run(db, ADMIN, 'import.undo', { batchId: result.batchId });
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks WHERE archived_at IS NULL').get()?.n, 0);
});

test('a task with a number in its notes is a row error and nothing is stored', () => {
  const db = withParents();
  const header = 'Record ID,Title,Notes,Associated Company IDs\n';
  const bad = importFile(db, tempCsv(`${header}9,Call back,SSN 123-45-6789,101\n`), 'tasks');
  assert.equal(bad.summary.errors.length, 1);
  assert.equal(count(db, 'tasks'), 0);
});

test('only an import actor may run the activity step', () => {
  const db = withParents();
  const input = { kind: 'note', occurredAt: '2025-01-01T00:00:00.000Z', ownerId: BANKER.id };
  assert.equal(
    statusOf(() => run(db, ADMIN, 'import.activity', input)),
    403,
  );
});

test('an import never undoes its parents while its history is still there', () => {
  const db = freshDatabase();
  const companies = importFile(db, 'hubspot-companies.csv', 'companies', true);
  importFile(db, 'hubspot-contacts.csv', 'contacts', true);
  importFile(db, activityFile('1,NOTE,2025-01-02,,Note,Text,101,,'), 'activities', true);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'import.undo', { batchId: companies.batchId })),
    409,
  );
});

test('the timeline marks imported history and keeps its original date', () => {
  const db = withParents();
  importFile(db, 'hubspot-activities.csv', 'activities', true);
  const company = db
    .prepare("SELECT id FROM companies WHERE legal_name = 'Acme Widgets LLC'")
    .get() as {
    id: string;
  };
  const html = timelineCard(db, { companyId: company.id }, { actor: BANKER }).toString();
  assert.match(html, /Imported from HubSpot/);
  assert.match(html, /datetime="2024-03-04T19:30:00.000Z"/);
  assert.match(html, /Mar 4, 2024/);
});

function visibleCount(db: DatabaseSync, actor: Actor, table: string): number {
  const where = visibleSql(loadSight(db, actor), table, 't');
  const row = db.prepare(`SELECT count(*) AS n FROM ${table} t WHERE ${where}`).get();
  return Number(row?.n);
}

type Team = ReturnType<typeof buildTeams>;

/** North and East (a walled team) each with a deal at one shared company, imported from HubSpot. */
function importedTeams(): Team {
  const world = buildTeams();
  const { db } = world;
  const deals =
    'Record ID,Deal name,Pipeline,Deal stage,Amount,Associated company record ID,Deal owner email\n';
  importFile(db, tempCsv('Record ID,Company name\n1,Teamco\n'), 'companies', true);
  const rows = [
    '10,Imported North,Commercial lending,Discovery,1000,1,test-north-banker@example.test',
    '11,Imported East,Commercial lending,Discovery,1000,1,test-east-banker@example.test',
  ];
  importFile(db, tempCsv(`${deals}${rows.join('\n')}\n`), 'deals', true);
  return world;
}

test('imported history takes the team of the deal it attaches to, so walls hold', () => {
  const { db, actors } = importedTeams();
  const history = activityFile(
    '1,NOTE,2025-01-02,test-north-banker@example.test,North history,Text,,,10',
    '2,NOTE,2025-01-03,test-north-banker@example.test,East deal history,Text,,,11',
    '3,CALL,2025-01-04,test-east-banker@example.test,East company note,Text,1,,',
  );
  const result = importFile(db, history, 'activities', true);
  assert.deepEqual(result.summary.errors, []);
  const id = (subject: string) =>
    (db.prepare('SELECT id FROM activities WHERE subject = ?').get(subject) as { id: string }).id;
  const east = id('East deal history');
  const url = new URL('http://local/activities');
  const northList = activitiesPage(db, actors.northBanker, url).toString();
  assert.match(northList, /North history/);
  assert.doesNotMatch(northList, /East deal history|East company note/);
  assert.equal(
    statusOf(() => activityPage(db, actors.northBanker, east)),
    404,
  );
  assert.equal(
    statusOf(() => activityPage(db, actors.northManager, east)),
    404,
  );
  assert.equal(
    statusOf(() => activityPage(db, actors.eastBanker, east)),
    0,
  );
  const company = (
    db.prepare("SELECT id FROM companies WHERE legal_name = 'Teamco'").get() as { id: string }
  ).id;
  const northView = timelineCard(db, { companyId: company }, { actor: actors.northBanker });
  assert.match(northView.toString(), /North history/);
  assert.doesNotMatch(northView.toString(), /East/);
  const eastView = timelineCard(db, { companyId: company }, { actor: actors.eastBanker });
  assert.match(eastView.toString(), /East company note/);
  assert.match(eastView.toString(), /East deal history/);
});

test('a task for a deal in a team its owner cannot see is a row error', () => {
  const { db } = importedTeams();
  const head = 'Record ID,Title,Task owner,Associated Deal IDs\n';
  const file = tempCsv(`${head}1,Wall test,test-north-banker@example.test,11\n`);
  const result = importFile(db, file, 'tasks', true);
  assert.equal(result.summary.errors.length, 1);
  assert.match(result.summary.errors[0]?.message ?? '', /cannot see the work/);
  assert.equal(count(db, 'tasks'), 0);
});

test('history in a walled team is out of reach of other teams in every read', () => {
  const { db, actors } = importedTeams();
  importFile(db, activityFile('1,CALL,2025-01-04,,Walled call,Text,,,11'), 'activities', true);
  const task = tempCsv(
    'Record ID,Title,Task owner,Associated Deal IDs\n1,Walled task,test-east-banker@example.test,11\n',
  );
  importFile(db, task, 'tasks', true);
  const unit = db.prepare('SELECT unit_id FROM tasks WHERE title = ?').get('Walled task');
  assert.ok(unit?.unit_id);
  const sees = (actor: Actor, table: string) => visibleCount(db, actor, table);
  assert.equal(sees(actors.northBanker, 'tasks'), 0);
  assert.equal(sees(actors.eastBanker, 'tasks'), 1);
  assert.equal(sees(actors.northBanker, 'activities'), 0);
  assert.equal(sees(actors.eastBanker, 'activities'), 1);
});

test('a date alone is noon, a time on the CRM clock is converted, and a Z time is kept', () => {
  const db = withParents();
  const file = activityFile(
    '1,NOTE,2025-01-02,,Date only,Text,101,,',
    '2,NOTE,2025-07-02 09:30,,Summer clock,Text,101,,',
    '3,NOTE,2025-07-02T09:30:00Z,,Explicit zone,Text,101,,',
  );
  assert.deepEqual(importFile(db, file, 'activities', true).summary.errors, []);
  const at = (subject: string) =>
    db.prepare('SELECT occurred_at FROM activities WHERE subject = ?').get(subject)?.occurred_at;
  assert.equal(at('Date only'), '2025-01-02T12:00:00.000Z');
  assert.equal(at('Summer clock'), '2025-07-02T13:30:00.000Z');
  assert.equal(at('Explicit zone'), '2025-07-02T09:30:00.000Z');
});

test('an undo refused for later imports names them by file and date, and works once they are undone', () => {
  const db = freshDatabase();
  const companies = importFile(db, 'hubspot-companies.csv', 'companies', true);
  importFile(db, 'hubspot-contacts.csv', 'contacts', true);
  const history = importFile(
    db,
    activityFile('1,NOTE,2025-01-02,,Note,Text,101,,'),
    'activities',
    true,
  );
  const refusal = (() => {
    try {
      run(db, ADMIN, 'import.undo', { batchId: companies.batchId });
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  })();
  assert.match(
    refusal,
    /^This import cannot be undone yet: later imports use its records\. Undo file\.csv \([A-Z][a-z]{2} \d{1,2}, \d{4}\) first\.$/,
  );
  assert.doesNotMatch(refusal, /someone else/);
  run(db, ADMIN, 'import.undo', { batchId: history.batchId });
  run(db, ADMIN, 'import.undo', { batchId: companies.batchId });
  assert.equal(count(db, 'companies WHERE archived_at IS NULL'), 0);
});

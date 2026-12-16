import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { pruneRecordViews } from '../src/domain/record-views.ts';
import {
  activitiesPastPeriod,
  auditPastPeriod,
  clearOldMailBodies,
  loadRetention,
  monthsBefore,
} from '../src/domain/retention.ts';
import { ADMIN, BANKER, MANAGER, count, freshDatabase, run, statusOf } from './helpers.ts';
import { startClient } from './sight-client.ts';

const NOW = '2026-12-16T12:00:00.000Z';
const OLD = '2024-06-01T09:00:00.000Z';
const RECENT = '2026-11-01T09:00:00.000Z';

type Schedule = {
  id: string;
  auditLogMonths: number | null;
  activitiesMonths: number | null;
  loggedMailMonths: number | null;
  recordViewsUntilIt: boolean;
};

const SCHEDULE: Schedule = {
  id: 'main',
  auditLogMonths: null,
  activitiesMonths: null,
  loggedMailMonths: null,
  recordViewsUntilIt: false,
};

function setSchedule(db: DatabaseSync, changes: Partial<Schedule>): void {
  run(db, ADMIN, 'retention.update', { ...SCHEDULE, ...changes }, loadRetention(db).version);
}

/** A logged email: the stored message and its timeline entry with an excerpt. */
function addLoggedMail(
  db: DatabaseSync,
  sentAt: string,
): { messageId: string; activityId: string } {
  const messageId = randomUUID();
  const activityId = randomUUID();
  db.prepare(
    `INSERT INTO mail_messages (id, internet_message_id, sent_at, from_address, subject, body_text, created_at)
     VALUES (?, ?, ?, 'client@example.test', 'Renewal', 'Full message text', ?)`,
  ).run(messageId, `<${messageId}@example.test>`, sentAt, sentAt);
  db.prepare(
    `INSERT INTO activities (id, kind, occurred_at, subject, body, origin, mail_message_id, created_by, created_at, updated_at)
     VALUES (?, 'email', ?, 'Renewal', 'Full message', 'outlook', ?, ?, ?, ?)`,
  ).run(activityId, sentAt, messageId, BANKER.id, sentAt, sentAt);
  return { messageId, activityId };
}

function messageOf(db: DatabaseSync, id: string) {
  return db
    .prepare('SELECT body_text, body_deleted_at, subject FROM mail_messages WHERE id = ?')
    .get(id) as {
    body_text: string;
    body_deleted_at: string | null;
    subject: string;
  };
}

function excerptOf(db: DatabaseSync, id: string): string | null {
  return (db.prepare('SELECT body FROM activities WHERE id = ?').get(id) as { body: string | null })
    .body;
}

test('the schedule starts as "until deleted by IT", and only admins change it, audited', () => {
  const db = freshDatabase();
  assert.deepEqual(loadRetention(db), {
    auditLogMonths: null,
    activitiesMonths: null,
    loggedMailMonths: null,
    recordViewsUntilIt: false,
    version: 1,
  });
  setSchedule(db, { auditLogMonths: 84, loggedMailMonths: 24 });
  assert.equal(loadRetention(db).auditLogMonths, 84);
  const audit = db
    .prepare("SELECT before_json, after_json FROM audit_log WHERE command = 'retention.update'")
    .get() as { before_json: string; after_json: string };
  assert.equal(JSON.parse(audit.before_json).audit_log_months, null);
  assert.equal(JSON.parse(audit.after_json).audit_log_months, 84);
  const tooShort = () => setSchedule(db, { auditLogMonths: 6 });
  assert.equal(statusOf(tooShort), 400);
  for (const actor of [MANAGER, BANKER]) {
    assert.equal(
      statusOf(() => run(db, actor, 'retention.update', SCHEDULE)),
      403,
    );
  }
});

test('logged mail text is kept while the setting is "until deleted by IT"', () => {
  const db = freshDatabase();
  const old = addLoggedMail(db, OLD);
  clearOldMailBodies(db, NOW);
  assert.equal(messageOf(db, old.messageId).body_text, 'Full message text');
  assert.equal(excerptOf(db, old.activityId), 'Full message');
  assert.equal(count(db, 'audit_log'), 0);
});

test('housekeeping empties logged mail text past its period and keeps the entry and subject', () => {
  const db = freshDatabase();
  const old = addLoggedMail(db, OLD);
  const recent = addLoggedMail(db, RECENT);
  setSchedule(db, { loggedMailMonths: 12 });
  clearOldMailBodies(db, NOW);
  const cleared = messageOf(db, old.messageId);
  assert.equal(cleared.body_text, '');
  assert.equal(cleared.subject, 'Renewal');
  assert.ok(cleared.body_deleted_at);
  assert.equal(excerptOf(db, old.activityId), null);
  assert.equal(count(db, 'activities'), 2);
  assert.equal(messageOf(db, recent.messageId).body_text, 'Full message text');
  assert.equal(excerptOf(db, recent.activityId), 'Full message');
  const audit = db
    .prepare("SELECT after_json FROM audit_log WHERE command = 'retention.clearMailBodies'")
    .all() as { after_json: string }[];
  assert.equal(audit.length, 1);
  assert.equal(JSON.parse(audit[0]!.after_json).cleared, 1);
  clearOldMailBodies(db, NOW);
  assert.equal(
    (
      db
        .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'retention.clearMailBodies'")
        .get() as { n: number }
    ).n,
    1,
    'a run with nothing to clear writes nothing',
  );
});

test('a stored body can only be emptied with its deletion stamp, never edited', () => {
  const db = freshDatabase();
  const { messageId } = addLoggedMail(db, OLD);
  const edit = () =>
    db.prepare("UPDATE mail_messages SET body_text = 'changed' WHERE id = ?").run(messageId);
  assert.throws(edit, /append-only/);
  const blankOnly = () =>
    db.prepare("UPDATE mail_messages SET body_text = '' WHERE id = ?").run(messageId);
  assert.throws(blankOnly, /append-only/);
});

test('record views are kept while the schedule keeps them until deleted by IT', () => {
  const db = freshDatabase();
  db.prepare(
    `INSERT INTO record_views (user_id, record_type, record_id, viewed_at) VALUES (?, 'company', ?, ?)`,
  ).run(BANKER.id, randomUUID(), '2020-01-01T00:00:00.000Z');
  setSchedule(db, { recordViewsUntilIt: true });
  pruneRecordViews(db);
  assert.equal(count(db, 'record_views'), 1);
  setSchedule(db, { recordViewsUntilIt: false });
  pruneRecordViews(db);
  assert.equal(count(db, 'record_views'), 0);
});

test('the audit log and activities are never deleted; the page counts what is past its period', async () => {
  const db = freshDatabase();
  addLoggedMail(db, OLD);
  addLoggedMail(db, RECENT);
  assert.equal(auditPastPeriod(db, NOW), null);
  assert.equal(activitiesPastPeriod(db, NOW), null);
  setSchedule(db, { activitiesMonths: 12, auditLogMonths: 12 });
  db.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id)
     VALUES (?, 'x', 'admin', 'company.create', 'company', 'y')`,
  ).run(OLD);
  const audits = count(db, 'audit_log');
  clearOldMailBodies(db, NOW);
  pruneRecordViews(db);
  assert.equal(count(db, 'audit_log'), audits);
  assert.equal(count(db, 'activities'), 2);
  assert.deepEqual({ ...activitiesPastPeriod(db, NOW) }, { count: 1, oldest: OLD });
  assert.deepEqual({ ...auditPastPeriod(db, NOW) }, { count: 1, oldest: OLD });
  const client = await startClient(db);
  try {
    const page = await client.get(ADMIN, '/admin/access');
    assert.equal(page.status, 200);
    assert.match(page.text, /Retention schedule/);
    assert.match(page.text, /<strong>1<\/strong> past their period/);
    const saved = await client.post(ADMIN, '/admin/retention', {
      auditLogMonths: '84',
      activitiesMonths: '',
      loggedMailMonths: '24',
      expectedVersion: String(loadRetention(db).version),
    });
    assert.equal(saved.location, '/admin/access?saved=log');
    assert.equal(loadRetention(db).activitiesMonths, null);
    assert.equal(loadRetention(db).loggedMailMonths, 24);
    assert.equal((await client.get(BANKER, '/admin/access')).status, 403);
    assert.equal((await client.post(MANAGER, '/admin/retention', {})).status, 403);
  } finally {
    client.close();
  }
});

test('a period of months ends on the same day and time that many months before', () => {
  assert.equal(monthsBefore(NOW, 12), '2025-12-16T12:00:00.000Z');
  assert.equal(monthsBefore('2026-03-31T08:00:00.000Z', 1), '2026-02-28T08:00:00.000Z');
});

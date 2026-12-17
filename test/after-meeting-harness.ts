import assert from 'node:assert/strict';
import type { Actor } from '../src/auth/actor.ts';
import { post, signIn } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

const PAST = 'Annual relationship review';
/** The follow-up a save makes is named after the meeting, with one "Follow up:" and no "Meeting:". */
const FOLLOW_UP = `Follow up: ${PAST}`;
export const OWN_NOTES = 'Walked the floor. They want a second press.';

export type Meeting = { id: string; body: string; dealId: string; companyId: string };

export function actorOf(harness: Harness, key: string): Actor {
  const email = key === 'dana' ? 'dana' : key;
  const row = harness.db
    .prepare('SELECT id, display_name AS name, role FROM users WHERE email LIKE ?')
    .get(`${email}%`) as unknown as Actor;
  return row;
}

export async function priyaWithMeeting(
  harness: Harness,
): Promise<{ priya: Browser; meeting: Meeting }> {
  const priya = await signIn(harness, 'priya');
  await post(harness, priya, '/me/outlook/connect');
  const row = harness.db
    .prepare(
      `SELECT a.id, a.body,
         (SELECT deal_id FROM activity_links WHERE activity_id = a.id AND deal_id IS NOT NULL) AS dealId,
         (SELECT company_id FROM activity_links WHERE activity_id = a.id AND company_id IS NOT NULL) AS companyId
       FROM activities a WHERE a.subject = ? AND a.kind = 'meeting'`,
    )
    .get(PAST) as Meeting;
  harness.db
    .prepare(
      `UPDATE deals SET stage_id = (SELECT s.id FROM pipeline_stages s WHERE s.pipeline_id = deals.pipeline_id
         AND s.kind = 'open' AND s.archived = 0 ORDER BY s.position LIMIT 1) WHERE id = ?`,
    )
    .run(row.dealId);
  return { priya, meeting: row };
}

export function fieldsOf(meeting: Meeting, more: Record<string, string> = {}) {
  return { activityId: meeting.id, notes: OWN_NOTES, followUpWhen: 'tomorrow', ...more };
}

export function one<T>(harness: Harness, sql: string, ...params: string[]): T {
  return harness.db.prepare(sql).get(...params) as T;
}

/** Sandra Lowell, the CFO a save added, is on the company, the deal and the meeting with the right roles. */
export function assertNewPerson(harness: Harness, meeting: Meeting): void {
  const person = one<{ id: string; title: string }>(
    harness,
    "SELECT id, title FROM contacts WHERE display_name = 'Sandra Lowell'",
  );
  assert.equal(person.title, 'CFO');
  assert.equal(
    one<{ role: string }>(
      harness,
      'SELECT role FROM company_contacts WHERE contact_id = ? AND company_id = ?',
      person.id,
      meeting.companyId,
    ).role,
    'cfo',
  );
  assert.equal(
    one<{ role: string }>(
      harness,
      'SELECT role FROM deal_contacts WHERE contact_id = ? AND deal_id = ?',
      person.id,
      meeting.dealId,
    ).role,
    'financial_contact',
  );
  assert.ok(
    one(
      harness,
      'SELECT 1 FROM activity_links WHERE activity_id = ? AND contact_id = ?',
      meeting.id,
      person.id,
    ),
    'the meeting links the new person',
  );
}

/** Everything a save changed is back: text, stage, task, follow-up, person. */
export function assertUndone(
  harness: Harness,
  meeting: Meeting,
  stageId: string,
  taskId: string,
): void {
  assert.equal(
    one<{ body: string }>(harness, 'SELECT body FROM activities WHERE id = ?', meeting.id).body,
    meeting.body,
  );
  assert.equal(
    one<{ stage_id: string }>(harness, 'SELECT stage_id FROM deals WHERE id = ?', meeting.dealId)
      .stage_id,
    stageId,
  );
  assert.equal(
    one<{ status: string }>(harness, 'SELECT status FROM tasks WHERE id = ?', taskId).status,
    'open',
  );
  assert.equal(
    one<{ n: number }>(
      harness,
      "SELECT count(*) AS n FROM tasks WHERE status = 'open' AND title = ?",
      FOLLOW_UP,
    ).n,
    0,
  );
  assert.equal(
    one<{ n: number }>(
      harness,
      "SELECT count(*) AS n FROM tasks WHERE status = 'cancelled' AND title = ?",
      FOLLOW_UP,
    ).n,
    1,
  );
  const person = one<{ archived_at: string | null; id: string }>(
    harness,
    "SELECT id, archived_at FROM contacts WHERE display_name = 'Sandra Lowell'",
  );
  assert.ok(person.archived_at);
  assert.equal(
    one(harness, 'SELECT 1 FROM deal_contacts WHERE contact_id = ?', person.id),
    undefined,
  );
}

/** A fully filled sheet: outcome, next stage, a task to finish and a new CFO. */
export function fullSheet(meeting: Meeting, taskId: string): Record<string, string> {
  return fieldsOf(meeting, {
    outcome: 'moving_ahead',
    moveStage: 'on',
    completeTaskId: taskId,
    personFirstName: 'Sandra',
    personLastName: 'Lowell',
    personTitle: 'CFO',
    personEmail: 'sandra.lowell@example.test',
    personPhone: '555-0142',
  });
}

/** The follow-up is due on the date shown, the old task is done and the deal moved on. */
export function assertFollowUpAndStage(
  harness: Harness,
  meeting: Meeting,
  saved: { due: string | null; taskId: string; stageBefore: string },
): void {
  const { due, taskId, stageBefore } = saved;
  const task = one<{ due_on: string; deal_id: string; type: string }>(
    harness,
    // The follow-up the save made; the seeded deal has another open follow-up of its own.
    "SELECT due_on, deal_id, type FROM tasks WHERE type = 'follow_up' AND status = 'open' AND deal_id = ? AND title = ?",
    meeting.dealId,
    FOLLOW_UP,
  );
  assert.equal(task.due_on, due);
  assert.equal(
    one<{ status: string }>(harness, 'SELECT status FROM tasks WHERE id = ?', taskId).status,
    'done',
  );
  const stageAfter = one<{ stage_id: string }>(
    harness,
    'SELECT stage_id FROM deals WHERE id = ?',
    meeting.dealId,
  ).stage_id;
  assert.notEqual(stageAfter, stageBefore);
}

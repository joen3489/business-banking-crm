import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { close, get, post, start } from './files-harness.ts';
import {
  OWN_NOTES,
  actorOf,
  assertFollowUpAndStage,
  assertNewPerson,
  fullSheet,
  assertUndone,
  fieldsOf,
  one,
  priyaWithMeeting,
} from './after-meeting-harness.ts';

test('one save puts notes on the Outlook meeting, adds a follow-up, moves the stage and adds a person', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const { priya, meeting } = await priyaWithMeeting(harness);
  const priyaActor = actorOf(harness, 'priya');
  const open = runCommand(harness.db, priyaActor, {
    command: 'task.create',
    idempotencyKey: randomUUID(),
    input: { title: 'Send the term sheet', dealId: meeting.dealId, type: 'follow_up' },
  }) as { id: string };
  const stageBefore = one<{ stage_id: string }>(
    harness,
    'SELECT stage_id FROM deals WHERE id = ?',
    meeting.dealId,
  ).stage_id;
  const meetings = one<{ n: number }>(
    harness,
    "SELECT count(*) AS n FROM activities WHERE kind = 'meeting'",
  ).n;

  const saved = await post(harness, priya, '/meetings/after', fullSheet(meeting, open.id));
  assert.equal(saved.status, 303);
  const back = new URL(saved.headers.get('location')!, 'http://local');
  assert.equal(back.pathname, `/deals/${meeting.dealId}`);
  assert.equal(back.searchParams.get('saved'), 'after');
  assert.match(back.searchParams.get('due') ?? '', /^\d{4}-\d{2}-\d{2}$/);

  const activity = one<{ body: string; version: number }>(
    harness,
    'SELECT body, version FROM activities WHERE id = ?',
    meeting.id,
  );
  assert.ok(activity.body.startsWith(meeting.body));
  assert.match(activity.body, /Outcome: Moving ahead/);
  assert.ok(activity.body.includes(OWN_NOTES));
  assert.equal(
    one<{ n: number }>(harness, "SELECT count(*) AS n FROM activities WHERE kind = 'meeting'").n,
    meetings,
    'no second timeline entry for the same meeting',
  );
  assertFollowUpAndStage(harness, meeting, {
    due: back.searchParams.get('due'),
    taskId: open.id,
    stageBefore,
  });
  assertNewPerson(harness, meeting);

  const landing = await (await get(harness, priya, `${back.pathname}${back.search}`)).text();
  assert.match(
    landing,
    /Saved\.\s*Follow-up due <time datetime="[\d-]+">\w{3} \w{3} \d+<\/time>\./,
  );
  assert.match(landing, new RegExp(`/meetings/after/${back.searchParams.get('receipt')}/undo`));
});

test('Undo puts back everything the save created or changed, once', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const { priya, meeting } = await priyaWithMeeting(harness);
  const priyaActor = actorOf(harness, 'priya');
  const open = runCommand(harness.db, priyaActor, {
    command: 'task.create',
    idempotencyKey: randomUUID(),
    input: { title: 'Send the term sheet', dealId: meeting.dealId },
  }) as { id: string };
  const deal = one<{ stage_id: string; version: number }>(
    harness,
    'SELECT stage_id, version FROM deals WHERE id = ?',
    meeting.dealId,
  );
  const saved = await post(
    harness,
    priya,
    '/meetings/after',
    fieldsOf(meeting, {
      moveStage: 'on',
      completeTaskId: open.id,
      personFirstName: 'Sandra',
      personLastName: 'Lowell',
      personTitle: 'CFO',
    }),
  );
  const back = new URL(saved.headers.get('location')!, 'http://local');
  const receipt = back.searchParams.get('receipt')!;
  const undone = await post(harness, priya, `/meetings/after/${receipt}/undo`, {
    returnTo: back.pathname,
  });
  assert.equal(undone.status, 303, await undone.clone().text());
  assert.match(undone.headers.get('location') ?? '', /saved=undone/);
  assertUndone(harness, meeting, deal.stage_id, open.id);
  const again = await post(harness, priya, `/meetings/after/${receipt}/undo`, {});
  assert.equal(again.status, 409);
});

test('a save from a deal logs one new meeting, and Undo deletes it', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const { priya, meeting } = await priyaWithMeeting(harness);
  const before = one<{ n: number }>(harness, 'SELECT count(*) AS n FROM activities').n;
  const saved = await post(harness, priya, '/meetings/after', {
    dealId: meeting.dealId,
    notes: 'Quick coffee with the owner.',
    followUpWhen: 'next_week',
  });
  assert.equal(saved.status, 303);
  const added = one<{ n: number }>(harness, 'SELECT count(*) AS n FROM activities').n;
  assert.equal(added, before + 1);
  const logged = one<{ id: string; subject: string; origin: string }>(
    harness,
    "SELECT id, subject, origin FROM activities WHERE body = 'Quick coffee with the owner.'",
  );
  assert.equal(logged.origin, 'manual');
  assert.match(logged.subject, /^Meeting: /);
  const receipt = new URL(saved.headers.get('location')!, 'http://local').searchParams.get(
    'receipt',
  );
  await post(harness, priya, `/meetings/after/${receipt}/undo`, {});
  assert.equal(one<{ n: number }>(harness, 'SELECT count(*) AS n FROM activities').n, before);
  assert.equal(
    one(harness, 'SELECT 1 FROM activity_links WHERE activity_id = ?', logged.id),
    undefined,
  );
});

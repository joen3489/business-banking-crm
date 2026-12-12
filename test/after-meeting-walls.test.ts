import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { close, get, post, signIn, start } from './files-harness.ts';
import { statusOf } from './helpers.ts';
import { actorOf, fieldsOf, one, priyaWithMeeting } from './after-meeting-harness.ts';

test('another banker cannot open, save onto or undo a meeting from a calendar that is not theirs', async () => {
  const harness = await start();
  const { priya, meeting } = await priyaWithMeeting(harness);
  const tom = await signIn(harness, 'tom');
  await post(harness, tom, '/me/outlook/connect');
  assert.equal((await get(harness, tom, `/meetings/after?activity=${meeting.id}`)).status, 404);
  const refused = await post(harness, tom, '/meetings/after', fieldsOf(meeting));
  assert.equal(refused.status, 404);
  assert.equal(
    one<{ body: string }>(harness, 'SELECT body FROM activities WHERE id = ?', meeting.id).body,
    meeting.body,
  );
  const page = await (await get(harness, tom, `/activities/${meeting.id}`)).text();
  assert.doesNotMatch(page, /Add notes and follow-up|your Outlook calendar/);
  const mine = await (await get(harness, priya, `/activities/${meeting.id}`)).text();
  assert.match(mine, /Add notes and follow-up/);
  assert.match(mine, /From your Outlook calendar/);
  assert.doesNotMatch(mine, /system:mail/);

  const saved = await post(harness, priya, '/meetings/after', fieldsOf(meeting));
  const receipt = new URL(saved.headers.get('location')!, 'http://local').searchParams.get(
    'receipt',
  );
  assert.equal((await post(harness, tom, `/meetings/after/${receipt}/undo`, {})).status, 404);
  const admin = await signIn(harness, 'dana');
  assert.equal((await get(harness, admin, `/meetings/after?activity=${meeting.id}`)).status, 200);
  await close(harness);
});

test('the command refuses a meeting on another banker calendar, whoever asks', async () => {
  const harness = await start();
  const { meeting } = await priyaWithMeeting(harness);
  const tom = actorOf(harness, 'tom');
  const attempt = () =>
    runCommand(harness.db, tom, {
      command: 'meeting.afterSave',
      idempotencyKey: randomUUID(),
      input: { activityId: meeting.id, notes: 'Mine now' },
    });
  assert.equal(statusOf(attempt), 404);
  await close(harness);
});

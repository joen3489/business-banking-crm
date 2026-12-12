import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { runCommand } from '../src/commands/index.ts';
import { close, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

async function text(harness: Harness, browser: Browser, path: string): Promise<string> {
  const reply = await get(harness, browser, path);
  assert.equal(reply.status, 200, path);
  return reply.text();
}

function actorOf(harness: Harness, browser: Browser): Actor {
  return harness.db
    .prepare('SELECT id, display_name AS name, role FROM users WHERE email = ?')
    .get(browser.email) as unknown as Actor;
}

const CALENDAR_SUBJECTS = [
  'Equipment financing review',
  'Fleet financing term sheet',
  'Site visit',
];

test('Meetings lists the banker own calendar meetings with Prep and After the meeting links', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  assert.match(await text(harness, priya, '/meetings'), /has not been read yet/);
  await post(harness, priya, '/me/outlook/connect');
  const page = await text(harness, priya, '/meetings');
  for (const subject of CALENDAR_SUBJECTS) {
    assert.match(page, new RegExp(subject), subject);
  }
  assert.match(page, /This week \(\d+\)|Next week \(\d+\)/);
  assert.match(
    page,
    /class="meeting-prep" href="\/companies\/[0-9a-f-]+\/prep\?meeting=[0-9a-f-]+"/,
  );
  assert.match(page, /href="\/meetings\/after\?activity=[0-9a-f-]+">After the meeting<\/a>/);
  assert.doesNotMatch(page, /Board packet walkthrough|Appointment|Pipeline huddle/);
  await close(harness);
});

test("another banker's calendar is refused: Meetings reads only the viewer's own connection", async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  const dana = await signIn(harness, 'dana');
  await post(harness, priya, '/me/outlook/connect');
  await post(harness, tom, '/me/outlook/connect');
  const toms = await text(harness, tom, '/meetings');
  assert.match(toms, /Board packet walkthrough/);
  for (const subject of CALENDAR_SUBJECTS) {
    assert.doesNotMatch(toms, new RegExp(subject), subject);
  }
  // An admin sees connections on the Outlook page, but Meetings is still only their own calendar.
  const admins = await text(harness, dana, '/meetings');
  for (const subject of [...CALENDAR_SUBJECTS, 'Board packet walkthrough']) {
    assert.doesNotMatch(admins, new RegExp(subject), subject);
  }
  await close(harness);
});

test('a meeting the banker logged by hand is listed; one logged by someone else is not', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  const company = harness.db
    .prepare('SELECT id FROM companies ORDER BY legal_name LIMIT 1')
    .get() as {
    id: string;
  };
  const inTwoDays = new Date(Date.now() + 2 * 86_400_000).toISOString();
  runCommand(harness.db, actorOf(harness, priya), {
    command: 'activity.log',
    idempotencyKey: crypto.randomUUID(),
    input: {
      kind: 'meeting',
      subject: 'Lunch with the owners',
      occurredAt: inTwoDays,
      companyId: company.id,
    },
  });
  const page = await text(harness, priya, '/meetings');
  assert.match(page, /Lunch with the owners/);
  assert.match(page, /After the meeting/);
  assert.doesNotMatch(await text(harness, tom, '/meetings'), /Lunch with the owners/);
  await close(harness);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoContactEmail } from '../src/demo/seed-data.ts';
import { close, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

function contactIdOf(harness: Harness, company: number, index: 0 | 1): string {
  const row = harness.db
    .prepare(`SELECT contact_id FROM contact_methods WHERE kind = 'email' AND value_normalized = ?`)
    .get(demoContactEmail(company, index)) as { contact_id: string };
  return row.contact_id;
}

async function text(harness: Harness, browser: Browser, path: string): Promise<string> {
  return (await get(harness, browser, path)).text();
}

test('Today lists the banker own upcoming meetings above Deals needing attention, with Prep links', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  assert.doesNotMatch(await text(harness, priya, '/'), /Upcoming meetings/);
  await post(harness, priya, '/me/outlook/connect');
  const today = await text(harness, priya, '/');
  assert.match(today, /Upcoming meetings \(3\)/);
  assert.ok(today.indexOf('Upcoming meetings') < today.indexOf('Deals needing attention'));
  for (const subject of [
    'Equipment financing review',
    'Fleet financing term sheet',
    'Site visit',
  ]) {
    assert.match(today, new RegExp(subject));
  }
  assert.match(
    today,
    /class="meeting-prep" href="\/companies\/[0-9a-f-]+\/prep\?meeting=[0-9a-f-]+"/,
  );
  assert.doesNotMatch(today, /Appointment|Pipeline huddle|Annual relationship review/);
  assert.doesNotMatch(today, /Board packet walkthrough/);
  await close(harness);
});

test('another banker never sees these meetings, and the second sync shows the cancelled one', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  await post(harness, priya, '/me/outlook/connect');
  assert.doesNotMatch(await text(harness, tom, '/'), /Upcoming meetings/);
  await post(harness, tom, '/me/outlook/connect');
  const toms = await text(harness, tom, '/');
  assert.match(toms, /Board packet walkthrough/);
  assert.doesNotMatch(toms, /Equipment financing review/);
  const sync = await post(harness, priya, '/me/outlook/sync');
  assert.match(sync.headers.get('location') ?? '', /sync=synced/);
  const today = await text(harness, priya, '/');
  assert.match(today, /Upcoming meetings \(2\)/);
  assert.doesNotMatch(today, /Site visit/);
  await close(harness);
});

test('a contact timeline shows Upcoming above past activity and strikes through the cancelled meeting', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await post(harness, priya, '/me/outlook/connect');
  await post(harness, priya, '/me/outlook/sync');
  const contact = contactIdOf(harness, 1, 0);
  const page = await text(harness, priya, `/contacts/${contact}`);
  const upcoming = page.indexOf('>Upcoming</h3>');
  assert.ok(upcoming > 0);
  assert.ok(upcoming < page.indexOf('Equipment financing review'));
  assert.ok(page.indexOf('Equipment financing review') < page.indexOf('>Past activity</h3>'));
  assert.match(page, /class="timeline-item timeline-cancelled"/);
  assert.match(page, /<span class="pill warn">Cancelled<\/span>/);
  assert.match(page, /Site visit/);
  assert.doesNotMatch(page, /Appointment/);
  const past = contactIdOf(harness, 6, 0);
  assert.doesNotMatch(await text(harness, priya, `/contacts/${past}`), />Upcoming<\/h3>/);
  await close(harness);
});

test('the connection page shows its own skip counts and asks to reconnect when permission is missing', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  await post(harness, priya, '/me/outlook/connect');
  await post(harness, tom, '/me/outlook/connect');
  const page = await text(harness, priya, '/me/outlook');
  assert.match(page, /Meetings marked private or confidential<\/td>\s*<td[^>]*>1</);
  assert.match(page, /Meetings with only credit union attendees<\/td>\s*<td[^>]*>1</);
  harness.db
    .prepare(
      `UPDATE mail_connections SET calendar_denied_at = '2999-01-01T00:00:00Z'
       WHERE user_id = (SELECT id FROM users WHERE email = ?)`,
    )
    .run(priya.email);
  assert.match(await text(harness, priya, '/me/outlook'), /Reconnect Outlook to turn on calendar/);
  assert.doesNotMatch(
    await text(harness, tom, '/me/outlook'),
    /Reconnect Outlook to turn on calendar/,
  );
  await close(harness);
});

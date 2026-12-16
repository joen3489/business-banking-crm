import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { close, post, signIn, start } from './files-harness.ts';
import type { Harness } from './files-harness.ts';

type Person = { id: string; value: string; name: string };

/** A contact whose email no other contact holds: the demo seeds some shared emails for duplicate review. */
function existing(harness: Harness): Person {
  return harness.db
    .prepare(
      `SELECT c.id, m.value, c.display_name AS name FROM contacts c
       JOIN contact_methods m ON m.contact_id = c.id
       WHERE m.kind = 'email' AND c.archived_at IS NULL
         AND (SELECT count(DISTINCT o.contact_id) FROM contact_methods o
              WHERE o.kind = 'email' AND o.value_normalized = m.value_normalized) = 1
       ORDER BY c.id LIMIT 1`,
    )
    .get() as Person;
}

function holders(harness: Harness, email: string): number {
  const row = harness.db
    .prepare(
      "SELECT count(DISTINCT contact_id) AS n FROM contact_methods WHERE kind = 'email' AND value_normalized = lower(?)",
    )
    .get(email) as { n: number };
  return row.n;
}

const NEWCOMER = { firstName: 'Zed', lastName: 'Newperson', followUp: 'on' };

test('an email edited on the review page to a held one is refused, the matches shown, the input kept', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const person = existing(harness);
  const before = holders(harness, person.value);
  const reply = await post(harness, priya, '/cards', { ...NEWCOMER, email0: person.value });
  const page = await reply.text();
  assert.equal(reply.status, 409);
  assert.match(page, new RegExp(`name="contactId" value="${person.id}"`));
  assert.match(page, /Same email/);
  assert.match(page, /name="firstName"[^>]*value="Zed"/);
  assert.equal(holders(harness, person.value), before);
  await close(harness);
});

test('a contact created between the read and the save is found at the save, not duplicated', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const email = 'late.arrival@example.test';
  const read = await post(harness, priya, '/cards/read', { cardText: `Zed Newperson\n${email}` });
  assert.doesNotMatch(await read.text(), /already in the CRM/);
  const actor = harness.db
    .prepare("SELECT id, display_name AS name FROM users WHERE role = 'banker' LIMIT 1")
    .get() as { id: string; name: string };
  runCommand(
    harness.db,
    { id: actor.id, name: actor.name, role: 'banker' },
    {
      command: 'contact.create',
      idempotencyKey: crypto.randomUUID(),
      input: { firstName: 'Late', lastName: 'Arrival', email, confirmDuplicate: false },
    },
  );
  assert.equal(holders(harness, email), 1);
  const reply = await post(harness, priya, '/cards', { ...NEWCOMER, email0: email });
  const page = await reply.text();
  assert.equal(reply.status, 409);
  assert.match(page, /Late Arrival/);
  assert.match(page, /name="contactId" value="new"/);
  assert.equal(holders(harness, email), 1);
  await close(harness);
});

test('only an explicit choice makes a duplicate: "Create a new contact" or "Create anyway"', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const person = existing(harness);
  const chosen = await post(harness, priya, '/cards', {
    ...NEWCOMER,
    email0: person.value,
    contactId: 'new',
  });
  assert.equal(chosen.status, 303);
  assert.equal(holders(harness, person.value), 2);
  const anyway = await post(harness, priya, '/cards', {
    ...NEWCOMER,
    lastName: 'Second',
    email0: person.value,
    confirmDuplicate: 'on',
  });
  assert.equal(anyway.status, 303);
  assert.equal(holders(harness, person.value), 3);
  await close(harness);
});

test('the review page defaults to the held email match, and offers "new" as a distinct choice', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const person = existing(harness);
  const page = await (
    await post(harness, priya, '/cards/read', { cardText: `Someone Else\n${person.value}` })
  ).text();
  assert.match(page, new RegExp(`name="contactId" value="${person.id}" checked`));
  assert.match(page, /name="contactId" value="new"/);
  const added = await post(harness, priya, '/cards', {
    ...NEWCOMER,
    email0: person.value,
    contactId: person.id,
  });
  assert.equal(added.status, 303);
  assert.equal(holders(harness, person.value), 1);
  await close(harness);
});

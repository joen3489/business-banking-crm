import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ANALYST, BANKER } from './helpers.ts';
import { insertRow } from '../src/commands/shared.ts';
import { deleteExpired } from '../src/enrichment/retention.ts';
import { planEnrollment } from '../src/sequences/plan.ts';
import { AppError } from '../src/errors.ts';
import { contactAt, enroll, makeSequence, world } from './sequence-harness.ts';
import type { World } from './sequence-harness.ts';
import { run, statusOf } from './helpers.ts';

const NOW = '2026-01-05T10:00:00.000Z';
const LATER = new Date('2027-06-01T00:00:00.000Z');
const PURPOSE = 'Referred by the owner to discuss a treasury management review';

/** An Apollo-found contact with a work email, linked to the first demo company. */
function apolloContact(w: World, name: string): string {
  const [first = '', last = ''] = name.split(' ');
  const id = insertRow(w.db, 'contacts', NOW, {
    first_name: first,
    last_name: last,
    display_name: name,
    name_normalized: name.toLowerCase(),
    created_by: w.marcus.id,
    found_by: 'apollo',
    found_by_user: w.marcus.id,
    apollo_person_id: `p-${randomUUID()}`,
  });
  insertRow(w.db, 'contact_methods', NOW, {
    contact_id: id,
    kind: 'email',
    value: `${first}@example.test`,
    value_normalized: `${first.toLowerCase()}@example.test`,
    is_primary: 1,
  });
  return id;
}

function row(db: DatabaseSync, id: string) {
  return db.prepare('SELECT * FROM contacts WHERE id = ?').get(id) as Record<string, unknown> & {
    version: number;
  };
}

/** Runs a contact command at the contact's current version. */
function act(
  w: World,
  actor: typeof w.priya,
  command: string,
  id: string,
  input = {},
  version?: number,
) {
  const current = (
    w.db.prepare('SELECT version FROM contacts WHERE id = ?').get(id) as {
      version: number;
    }
  ).version;
  return run(w.db, actor, command, { id, ...input }, version ?? current);
}

test('marking a contact as met records who and when, and a second mark is refused', async () => {
  const w = await world();
  const id = apolloContact(w, 'Riley Testcase');
  act(w, w.priya, 'contact.markMet', id);
  const met = row(w.db, id);
  assert.equal(met.met_by, w.priya.id);
  assert.ok(met.met_at);
  assert.equal(met.version, 2);
  assert.equal(
    statusOf(() => act(w, w.priya, 'contact.markMet', id)),
    409,
  );
  const audited = w.db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'contact.markMet'")
    .get() as { n: number };
  assert.equal(audited.n, 1);
});

test('a business purpose is 10 to 500 characters, trimmed, and keeps who and when', async () => {
  const w = await world();
  const id = apolloContact(w, 'Riley Testcase');
  for (const reason of ['too short', '   short   ', 'x'.repeat(501)]) {
    assert.equal(
      statusOf(() => act(w, w.priya, 'contact.recordBusinessPurpose', id, { reason })),
      400,
    );
  }
  act(w, w.priya, 'contact.recordBusinessPurpose', id, { reason: `  ${PURPOSE}  ` });
  const saved = row(w.db, id);
  assert.equal(saved.business_purpose, PURPOSE);
  assert.equal(saved.purpose_by, w.priya.id);
  assert.ok(saved.purpose_at);
});

test('the contact commands refuse a contact Apollo did not find, an analyst, a stale version and account numbers', async () => {
  const w = await world();
  const plain = contactAt(w, 3);
  assert.equal(
    statusOf(() => act(w, w.priya, 'contact.markMet', plain)),
    409,
  );
  assert.equal(
    statusOf(() => act(w, w.priya, 'contact.recordBusinessPurpose', plain, { reason: PURPOSE })),
    409,
  );
  const id = apolloContact(w, 'Riley Testcase');
  assert.equal(
    statusOf(() => act(w, ANALYST, 'contact.markMet', id)),
    403,
  );
  assert.equal(statusOf(() => act(w, BANKER, 'contact.markMet', id)) === 403, false);
  assert.equal(
    statusOf(() => act(w, w.priya, 'contact.markMet', id, {}, 7)),
    409,
  );
  const refused = statusOf(() =>
    act(w, w.priya, 'contact.recordBusinessPurpose', id, {
      reason: 'Routing number 021000021 is on file for them',
    }),
  );
  assert.ok(refused >= 400 && refused < 500);
  assert.equal(row(w.db, id).business_purpose, null);
});

test('a contact found by Apollo cannot be enrolled until met or given a purpose, and the refusal names both ways', async () => {
  const w = await world();
  const sequence = makeSequence(w, [0]);
  const guarded = apolloContact(w, 'Riley Testcase');
  const calls = w.calls.length;
  let message = '';
  try {
    enroll(w, sequence, [guarded]);
  } catch (error) {
    assert.ok(error instanceof AppError);
    assert.equal(error.status, 409);
    message = error.message;
  }
  assert.match(message, /Riley Testcase was found by Apollo and has not been met/);
  assert.match(message, /Mark them as met, or record a business purpose/);
  assert.equal(w.calls.length, calls, 'nothing is sent');
  const plan = planEnrollment(w.db, sequence, w.priya, [guarded]);
  assert.match(plan[0]?.skip ?? '', /found by Apollo/);

  act(w, w.priya, 'contact.markMet', guarded);
  assert.equal(enroll(w, sequence, [guarded]).enrolled, 1);

  const second = apolloContact(w, 'Jordan Fakename');
  assert.equal(
    statusOf(() => enroll(w, sequence, [second])),
    409,
  );
  act(w, w.priya, 'contact.recordBusinessPurpose', second, { reason: PURPOSE });
  assert.equal(enroll(w, sequence, [second]).enrolled, 1);
});

test('a guarded contact in a mixed list stops the whole enrollment', async () => {
  const w = await world();
  const sequence = makeSequence(w, [0]);
  const guarded = apolloContact(w, 'Riley Testcase');
  const ordinary = contactAt(w, 21);
  assert.equal(
    statusOf(() => enroll(w, sequence, [ordinary, guarded])),
    409,
  );
  const none = w.db
    .prepare('SELECT count(*) AS n FROM sequence_enrollments WHERE contact_id IN (?, ?)')
    .get(ordinary, guarded) as { n: number };
  assert.equal(none.n, 0);
});

test('retention archives an Apollo contact nobody acted on, and keeps the rest', async () => {
  const w = await world();
  const idle = apolloContact(w, 'Riley Testcase');
  const met = apolloContact(w, 'Sam Sample');
  const purposeful = apolloContact(w, 'Pat Placeholder');
  const edited = apolloContact(w, 'Jordan Fakename');
  const inDeal = apolloContact(w, 'Casey Dealrole');
  const listed = apolloContact(w, 'Morgan Listed');
  act(w, w.priya, 'contact.markMet', met);
  act(w, w.priya, 'contact.recordBusinessPurpose', purposeful, { reason: PURPOSE });
  act(w, w.priya, 'contact.update', edited, {
    firstName: 'Jordan',
    lastName: 'Fakename',
    title: 'Controller',
  });
  w.db
    .prepare(
      `INSERT INTO deal_contacts (deal_id, contact_id, role, created_by, created_at)
       VALUES (?, ?, 'influencer', ?, ?)`,
    )
    .run(w.seed.deals[0], inDeal, w.marcus.id, NOW);
  w.db
    .prepare(
      `INSERT INTO prospect_entries (id, list_id, contact_id, added_by, created_at, updated_at)
       SELECT ?, id, ?, ?, ?, ? FROM prospect_lists LIMIT 1`,
    )
    .run(randomUUID(), listed, w.marcus.id, NOW, NOW);
  const company = w.seed.companies[0];
  const lookup = randomUUID();
  w.db
    .prepare(
      `INSERT INTO enrichment_lookups (id, provider, company_id, started_by, started_at, sent_json, outcome, finished_at)
       VALUES (?, 'apollo', ?, ?, ?, '{}', 'ok', ?)`,
    )
    .run(lookup, company, w.marcus.id, NOW, NOW);
  w.db
    .prepare(
      `INSERT INTO contact_possible_matches
         (id, contact_id, lookup_id, company_id, apollo_person_id, found_name, found_title, reason, created_at)
       VALUES (?, ?, ?, ?, 'x', 'X', '', 'email', ?)`,
    )
    .run(randomUUID(), idle, lookup, company, NOW);
  const days = { apollo: 30, relpro: 30, viq: 30 };
  const removed = deleteExpired(w.db, days, LATER);
  assert.equal(removed.contacts >= 1, true);
  const archived = (id: string) => row(w.db, id).archived_at !== null;
  assert.equal(archived(idle), true);
  for (const kept of [met, purposeful, edited, inDeal, listed]) {
    assert.equal(archived(kept), false, kept);
  }
  assert.ok(row(w.db, idle), 'the contact row stays');
  const notes = w.db.prepare('SELECT count(*) AS n FROM contact_possible_matches').get() as {
    n: number;
  };
  assert.equal(notes.n, 0);
});

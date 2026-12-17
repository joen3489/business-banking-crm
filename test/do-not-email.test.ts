import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { planEnrollment } from '../src/sequences/plan.ts';
import { runSequences } from '../src/sequences/runner.ts';
import { close, connect, get, post, signIn, start } from './files-harness.ts';
import {
  contactAt,
  enroll,
  enrollmentOf,
  makeDue,
  makeSequence,
  world,
} from './sequence-harness.ts';
import { ADMIN, BANKER, addUser, freshDatabase, run, statusOf } from './helpers.ts';

function flag(w: { db: Parameters<typeof run>[0] }, actor: Parameters<typeof run>[1], id: string) {
  const version = (
    w.db.prepare('SELECT version FROM contacts WHERE id = ?').get(id) as {
      version: number;
    }
  ).version;
  return run(w.db, actor, 'contact.setDoNotEmail', { id, note: 'Asked by phone' }, version);
}

test('every sequence claim checks Do not email and stops the enrollment', async () => {
  const w = await world();
  const sequence = makeSequence(w, [0, 2]);
  const contact = contactAt(w, 20);
  assert.equal(enroll(w, sequence, [contact]).enrolled, 1);
  flag(w, w.priya, contact);
  const enrollment = enrollmentOf(w, contact);
  const claimed = runCommand(w.db, ADMIN, {
    command: 'sequenceStep.claim',
    idempotencyKey: randomUUID(),
    input: { enrollmentId: enrollment.id, at: w.clock.now.toISOString() },
  }) as unknown as { outcome: string; reason: string };
  assert.deepEqual(claimed, { outcome: 'stopped', reason: 'do_not_email' });
  const stopped = enrollmentOf(w, contact);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.stop_reason, 'do_not_email');
  const note = w.db
    .prepare(
      `SELECT a.subject FROM activities a JOIN activity_links l ON l.activity_id = a.id
       WHERE l.contact_id = ? AND a.subject LIKE 'Sequence stopped%'`,
    )
    .get(contact) as { subject: string };
  assert.equal(note.subject, 'Sequence stopped: contact is marked Do not email');
  const sends = w.db
    .prepare('SELECT count(*) AS n FROM sequence_sends WHERE enrollment_id = ?')
    .get(enrollment.id) as { n: number };
  assert.equal(sends.n, 0, 'no intent is recorded, so nothing is sent');
});

test('the runner never sends to a contact marked Do not email', async () => {
  const w = await world();
  const sequence = makeSequence(w, [0]);
  const contact = contactAt(w, 21);
  enroll(w, sequence, [contact]);
  flag(w, w.priya, contact);
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(enrollmentOf(w, contact).stop_reason, 'do_not_email');
  assert.equal(w.calls.filter((call) => call.endsWith('/send')).length, 0);
});

test('enrolment skips a contact marked Do not email, and the preview says why', async () => {
  const w = await world();
  const sequence = makeSequence(w, [0]);
  const flagged = contactAt(w, 22);
  const other = contactAt(w, 23);
  flag(w, w.priya, flagged);
  const plan = planEnrollment(w.db, sequence, w.priya, [flagged, other]);
  assert.equal(plan.find((entry) => entry.contactId === flagged)?.skip, 'Marked Do not email');
  assert.equal(plan.find((entry) => entry.contactId === other)?.skip, null);
  const result = enroll(w, sequence, [flagged, other]);
  assert.deepEqual([result.enrolled, result.skipped], [1, 1]);
});

test('Do not email is audited, needs a note to clear and survives a merge', () => {
  const db = freshDatabase();
  addUser(db, BANKER);
  const first = run(db, BANKER, 'contact.create', { firstName: 'Ada', lastName: 'Quill' });
  const second = run(db, BANKER, 'contact.create', {
    firstName: 'Ada',
    lastName: 'Quill',
    confirmDuplicate: true,
  });
  run(db, BANKER, 'contact.setDoNotEmail', { id: second.id, note: 'Said stop' }, 1);
  assert.equal(
    statusOf(() => run(db, BANKER, 'contact.setDoNotEmail', { id: second.id }, 2)),
    409,
  );
  const audit = db
    .prepare("SELECT after_json FROM audit_log WHERE command = 'contact.setDoNotEmail'")
    .get() as { after_json: string };
  assert.match(audit.after_json, /"do_not_email_note":"Said stop"/);
  assert.equal(
    statusOf(() => run(db, BANKER, 'contact.clearDoNotEmail', { id: second.id, note: '' }, 2)),
    400,
  );
  run(
    db,
    ADMIN,
    'contact.merge',
    { survivorId: first.id, loserId: second.id, takeFromLoser: [] },
    1,
  );
  const survivor = db
    .prepare('SELECT do_not_email_at FROM contacts WHERE id = ?')
    .get(first.id) as {
    do_not_email_at: string | null;
  };
  assert.ok(survivor.do_not_email_at, 'the merged contact keeps the request');
});

test('the contact header shows Do not email; Compose warns and refuses to send', async () => {
  const calls: string[] = [];
  const harness = await start((url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    return null;
  });
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const contact = harness.seed.contacts[8]![0]!;
  const address = (
    harness.db
      .prepare(
        "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
      )
      .get(contact) as { v: string }
  ).v;
  const marked = await post(harness, priya, `/contacts/${contact}/do-not-email`, {
    note: 'Asked on a call',
    expectedVersion: '1',
  });
  assert.equal(marked.status, 303);
  assert.match(marked.headers.get('location') ?? '', /saved=do-not-email/);
  const page = await (await get(harness, priya, `/contacts/${contact}?saved=do-not-email`)).text();
  assert.match(page, /<span class="pill bad">Do not email<\/span>/);
  assert.match(page, /Saved\. Marked Do not email\./);
  assert.match(page, /Allow email again/);
  assert.match(
    page,
    /Do not email since: none → [A-Z][a-z]{2} \d{1,2}(, \d{4})?, \d{1,2}:\d{2} [AP]M</,
  );
  assert.doesNotMatch(
    page,
    /Do not email since: none → \d{4}-/,
    'the Changes card writes the date out',
  );
  const compose = await (await get(harness, priya, `/contacts/${contact}/email`)).text();
  assert.match(compose, /is marked Do not email\. Remove them from To and Cc before sending\./);
  calls.length = 0;
  const refused = await post(harness, priya, `/contacts/${contact}/email`, {
    to: address,
    subject: 'Hello',
    body: 'Checking in.',
  });
  assert.notEqual(refused.status, 303);
  assert.match(await refused.text(), /marked Do not email/);
  assert.equal(
    calls.filter((call) => /\/me\/messages/.test(call)).length,
    0,
    'nothing reaches Microsoft',
  );
  await close(harness);
});

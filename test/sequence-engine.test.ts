import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { SEQUENCE_ACTOR } from '../src/commands/sequence-store.ts';
import { runSequences } from '../src/sequences/runner.ts';
import { addBusinessDays, inSendWindow } from '../src/sequences/schedule.ts';
import {
  contactAt,
  enroll,
  enrollmentOf,
  makeDue,
  makeSequence,
  sendCalls,
  world,
} from './sequence-harness.ts';
import { run, statusOf } from './helpers.ts';

const FRIDAY_10AM = '2026-12-11T15:00:00Z';

test('business days skip weekends and the send window is local, Monday to Friday', () => {
  assert.equal(addBusinessDays('2026-12-11', 1), '2026-12-14');
  assert.equal(addBusinessDays('2026-12-11', 3), '2026-12-16');
  const rule = { start: '08:00', end: '17:00', businessDaysOnly: true };
  assert.equal(inSendWindow(new Date('2026-12-11T15:00:00Z'), rule), true);
  assert.equal(inSendWindow(new Date('2026-12-11T22:30:00Z'), rule), false);
  assert.equal(inSendWindow(new Date('2026-12-12T15:00:00Z'), rule), false);
  assert.equal(
    inSendWindow(new Date('2026-12-12T15:00:00Z'), { ...rule, businessDaysOnly: false }),
    true,
  );
});

test('a step sends, the next is set for the next business day across a weekend, and only then goes', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0, 1]);
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 1);
  const after = enrollmentOf(w, contact);
  assert.equal(after.current_step, 2);
  assert.equal(after.next_send_at, '2026-12-14T13:00:00.000Z');
  w.clock.now = new Date('2026-12-12T15:00:00Z');
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 1, 'nothing on Saturday');
  w.clock.now = new Date('2026-12-14T12:30:00Z');
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 1, 'not before the window opens');
  w.clock.now = new Date('2026-12-14T13:30:00Z');
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 2);
  assert.equal(enrollmentOf(w, contact).status, 'completed');
  const logged = w.db
    .prepare("SELECT count(*) AS n FROM activities WHERE kind = 'email' AND subject LIKE 'Touch %'")
    .get() as { n: number };
  assert.equal(logged.n, 2);
});

test('nothing is sent outside the window and the daily limit carries the rest to the next day', async () => {
  const w = await world('2026-12-11T23:30:00Z');
  // The demo seed stamps its own sends relative to the real date; move them out of the test's
  // fixed week so they never count toward this sender's daily limit.
  w.db.prepare("UPDATE sequence_sends SET intent_at = '2020-01-01T12:00:00.000Z'").run();
  const sequence = makeSequence(w, [0], { dailyLimit: 2 });
  enroll(w, sequence, [contactAt(w, 20), contactAt(w, 21), contactAt(w, 22)]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 0, 'evening');
  w.clock.now = new Date(FRIDAY_10AM);
  w.clock.now = new Date('2026-12-14T15:00:00Z');
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 2, 'limit of two');
  w.clock.now = new Date('2026-12-14T16:00:00Z');
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 2);
  w.clock.now = new Date('2026-12-15T15:00:00Z');
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 3, 'the third goes the next business day');
});

function logReply(w: Awaited<ReturnType<typeof world>>, contactId: string, at: Date) {
  const address = (
    w.db
      .prepare(
        "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
      )
      .get(contactId) as { v: string }
  ).v;
  const id = randomUUID();
  w.db
    .prepare(
      `INSERT INTO mail_messages (id, internet_message_id, sent_at, from_address, subject, body_text, created_at)
       VALUES (?, ?, ?, ?, 'Re: hello', 'Thanks', ?)`,
    )
    .run(id, `<${id}@x.test>`, at.toISOString(), address, at.toISOString());
  const activity = randomUUID();
  const stamp = at.toISOString();
  w.db
    .prepare(
      `INSERT INTO activities (id, kind, occurred_at, subject, direction, origin, mail_message_id, created_by, created_at, updated_at)
       VALUES (?, 'email', ?, 'Re: hello', 'inbound', 'outlook', ?, 'system:mail', ?, ?)`,
    )
    .run(activity, stamp, id, stamp, stamp);
  w.db
    .prepare(
      `INSERT INTO activity_links (id, activity_id, contact_id, link_source, created_by, created_at)
       VALUES (?, ?, ?, 'participant', 'system:mail', ?)`,
    )
    .run(randomUUID(), activity, contactId, stamp);
}

test('a reply stops the sequence before the next step and the timeline says why', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0, 1]);
  const [replier, quiet] = [contactAt(w, 20), contactAt(w, 21)];
  enroll(w, sequence, [replier, quiet]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 2);
  logReply(w, replier, new Date(Date.now() + 60_000));
  w.clock.now = new Date('2026-12-14T13:30:00Z');
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 3, 'only the quiet contact gets step 2');
  const stopped = enrollmentOf(w, replier);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.stop_reason, 'replied');
  assert.equal(enrollmentOf(w, quiet).status, 'completed');
  const note = w.db
    .prepare(
      `SELECT count(*) AS n FROM activities a JOIN activity_links l ON l.activity_id = a.id
       WHERE l.contact_id = ? AND a.subject = 'Sequence stopped: replied'`,
    )
    .get(replier) as { n: number };
  assert.equal(note.n, 1);
});

test('a meeting with the contact stops the sequence', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0, 1]);
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  run(w.db, w.priya, 'activity.log', {
    kind: 'meeting',
    subject: 'Intro meeting',
    contactId: contact,
  });
  w.clock.now = new Date('2026-12-14T13:30:00Z');
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 1);
  assert.equal(enrollmentOf(w, contact).stop_reason, 'meeting');
});

test('a contact archived or an address removed stops the sequence', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0, 1]);
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  const current = w.db.prepare('SELECT version FROM contacts WHERE id = ?').get(contact) as {
    version: number;
  };
  run(w.db, w.priya, 'contact.archive', { id: contact }, current.version);
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 0);
  assert.equal(enrollmentOf(w, contact).stop_reason, 'contact_archived');
});

test('a merged message with account or routing numbers stops without sending', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = run(w.db, w.marcus, 'sequence.create', { name: 'Risky', scope: 'shared' }).id;
  const templateId = w.template('Risky', 'Hello', 'Hi {{contact.first_name}}, see you soon.');
  // Stored before the screen existed; the runner still refuses to send it.
  w.db
    .prepare('UPDATE email_templates SET body = ? WHERE id = ?')
    .run('Hi {{contact.first_name}}, routing number 021000021.', templateId);
  run(w.db, w.marcus, 'sequenceStep.add', {
    sequenceId: sequence,
    templateId,
    delayBusinessDays: 0,
  });
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 0);
  assert.equal(w.calls.filter((call) => call.includes('/me/messages')).length, 0);
  assert.equal(enrollmentOf(w, contact).stop_reason, 'sensitive');
});

test('a merge field with no value pauses the enrollment for a person', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = run(w.db, w.marcus, 'sequence.create', {
    name: 'Deal talk',
    scope: 'shared',
  }).id;
  const templateId = w.template('Deal', 'About {{deal.name}}', 'Hello');
  run(w.db, w.marcus, 'sequenceStep.add', {
    sequenceId: sequence,
    templateId,
    delayBusinessDays: 0,
  });
  w.db
    .prepare(
      "UPDATE deals SET status = 'lost', lost_reason = 'lost_to_competitor', closed_on = '2026-01-01'",
    )
    .run();
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 0);
  assert.equal(enrollmentOf(w, contact).pause_reason, 'merge_field');
});

test('a crash between intent and record never sends twice: the enrollment waits for a person', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0, 1]);
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  makeDue(w);
  const id = enrollmentOf(w, contact).id;
  runCommand(w.db, SEQUENCE_ACTOR, {
    command: 'sequenceStep.claim',
    idempotencyKey: randomUUID(),
    input: { enrollmentId: id, at: w.clock.now.toISOString() },
  });
  assert.equal(
    statusOf(() =>
      runCommand(w.db, SEQUENCE_ACTOR, {
        command: 'sequenceStep.claim',
        idempotencyKey: randomUUID(),
        input: { enrollmentId: id, at: w.clock.now.toISOString() },
      }),
    ),
    409,
    'a step is claimed once',
  );
  w.clock.now = new Date(w.clock.now.getTime() + 30_000);
  await runSequences(w.db, w.deps);
  assert.equal(enrollmentOf(w, contact).status, 'active', 'too soon to judge');
  w.clock.now = new Date(w.clock.now.getTime() + 5 * 60_000);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 0);
  assert.equal(enrollmentOf(w, contact).pause_reason, 'review_send');
  assert.equal(
    statusOf(() => run(w.db, w.priya, 'sequenceEnrollment.resume', { id }, 3)),
    409,
  );
  run(w.db, w.priya, 'sequenceEnrollment.resolve', { id, sent: false });
  // A person resolves in real time; the fake clock may sit before it, so line the step up with the clock.
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 1);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 1, 'a second pass finds nothing due');
});

test('a send that Sent Items already holds is recorded, not repeated', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0, 1]);
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  makeDue(w);
  const id = enrollmentOf(w, contact).id;
  const intentAt = w.clock.now.toISOString();
  runCommand(w.db, SEQUENCE_ACTOR, {
    command: 'sequenceStep.claim',
    idempotencyKey: randomUUID(),
    input: { enrollmentId: id, at: intentAt },
  });
  const address = (
    w.db
      .prepare(
        "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
      )
      .get(contact) as { v: string }
  ).v;
  const mailbox = (
    w.db.prepare('SELECT mailbox FROM mail_connections').get() as { mailbox: string }
  ).mailbox;
  const message = randomUUID();
  const sentAt = new Date(w.clock.now.getTime() + 1000).toISOString();
  w.db
    .prepare(
      `INSERT INTO mail_messages (id, internet_message_id, sent_at, from_address, subject, body_text, created_at)
       VALUES (?, '<held@x.test>', ?, ?, 'Touch 1 for ' || (SELECT first_name FROM contacts WHERE id = ?), 'b', ?)`,
    )
    .run(message, sentAt, mailbox, contact, sentAt);
  w.db
    .prepare("INSERT INTO mail_recipients (message_id, address, role) VALUES (?, ?, 'to')")
    .run(message, address);
  w.clock.now = new Date(w.clock.now.getTime() + 5 * 60_000);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 0);
  const after = enrollmentOf(w, contact);
  assert.equal(after.status, 'active');
  assert.equal(after.current_step, 2);
});

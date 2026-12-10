import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { runSequences } from '../src/sequences/runner.ts';
import { addressOf, deliver, firstStepSent } from './sequence-inbound-harness.ts';
import {
  contactAt,
  enroll,
  enrollmentOf,
  makeDue,
  makeSequence,
  world,
} from './sequence-harness.ts';

const FRIDAY_10AM = '2026-12-11T15:00:00Z';

test('a bounce matches whole addresses only, and never when two enrollments are named', async () => {
  const w = await world(FRIDAY_10AM);
  const first = contactAt(w, 20);
  const second = contactAt(w, 21);
  const sequence = makeSequence(w, [0, 1]);
  enroll(w, sequence, [first, second]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  const address = addressOf(w, first);
  const report = { from: 'mailer-daemon@mail.example.test', subject: 'Undeliverable: Touch 1' };
  for (const body of [`Failed: joe${address}`, `Failed: ${address}.au`, `Failed: x${address}x`]) {
    deliver(w, w.priya.id, { ...report, body });
    assert.equal(enrollmentOf(w, first).status, 'active', body);
  }
  deliver(w, w.priya.id, { ...report, body: `${address} and ${addressOf(w, second)} failed` });
  assert.equal(enrollmentOf(w, first).status, 'active');
  assert.equal(enrollmentOf(w, second).status, 'active');
  deliver(w, w.priya.id, {
    ...report,
    body: 'see header',
    headers: { 'x-failed-recipients': address },
  });
  assert.equal(enrollmentOf(w, first).stop_reason, 'bounced');
  assert.equal(enrollmentOf(w, second).status, 'active');
});

test('a delay notice from the mail daemon does not bounce the enrollment', async () => {
  const w = await world(FRIDAY_10AM);
  const contact = contactAt(w, 22);
  await firstStepSent(w, contact);
  deliver(w, w.priya.id, {
    from: 'postmaster@mail.example.test',
    subject: 'Delivery delayed: Touch 1',
    body: `Will retry ${addressOf(w, contact)}`,
  });
  assert.equal(enrollmentOf(w, contact).status, 'active');
});

test('a real reply with a suppress header and an "Auto:" subject stops the sequence', async () => {
  const w = await world(FRIDAY_10AM);
  const contact = contactAt(w, 23);
  await firstStepSent(w, contact);
  deliver(w, w.priya.id, {
    from: addressOf(w, contact),
    subject: 'Auto: fleet loan question',
    body: 'Can we talk about a fleet loan?',
    headers: { 'x-auto-response-suppress': 'All' },
  });
  const stored = w.db
    .prepare("SELECT auto_reply, body_text FROM mail_messages WHERE subject LIKE 'Auto:%'")
    .get() as { auto_reply: number; body_text: string };
  assert.equal(stored.auto_reply, 0);
  assert.match(stored.body_text, /fleet loan/);
  w.clock.now = new Date('2026-12-14T13:30:00Z');
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(enrollmentOf(w, contact).stop_reason, 'replied');
});

test('a reply still stops the sequence after its logged email is unlinked', async () => {
  const w = await world(FRIDAY_10AM);
  const contact = contactAt(w, 24);
  await firstStepSent(w, contact);
  deliver(w, w.priya.id, { from: addressOf(w, contact), subject: 'Re: Touch 1', body: 'Yes' });
  const activity = w.db
    .prepare(
      "SELECT a.id, l.id AS link FROM activities a JOIN activity_links l ON l.activity_id = a.id WHERE a.subject = 'Re: Touch 1' AND l.contact_id = ?",
    )
    .get(contact) as { id: string; link: string };
  const others = w.db
    .prepare('SELECT id FROM activity_links WHERE activity_id = ? AND id <> ?')
    .all(activity.id, activity.link) as { id: string }[];
  for (const other of others) {
    runCommand(w.db, w.priya, {
      command: 'mail.unlinkMessage',
      idempotencyKey: randomUUID(),
      input: { id: activity.id, linkId: other.id },
    });
  }
  runCommand(w.db, w.priya, {
    command: 'mail.unlinkMessage',
    idempotencyKey: randomUUID(),
    input: { id: activity.id, linkId: activity.link },
  });
  assert.equal(
    (
      w.db.prepare("SELECT count(*) AS n FROM activities WHERE subject = 'Re: Touch 1'").get() as {
        n: number;
      }
    ).n,
    0,
  );
  w.clock.now = new Date('2026-12-14T13:30:00Z');
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(enrollmentOf(w, contact).stop_reason, 'replied');
});

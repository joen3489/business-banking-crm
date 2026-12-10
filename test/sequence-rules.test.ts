import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { MAIL_ACTOR } from '../src/commands/mail.ts';
import { federalReserveHolidays } from '../src/domain/holidays.ts';
import { classifyInbound } from '../src/sequences/inbound.ts';
import { runSequences } from '../src/sequences/runner.ts';
import { addBusinessDays } from '../src/sequences/schedule.ts';
import { planEnrollment } from '../src/sequences/plan.ts';
import { sessionFor, start } from './mail-harness.ts';
import {
  contactAt,
  enroll,
  enrollmentOf,
  makeDue,
  makeSequence,
  sendCalls,
  world,
} from './sequence-harness.ts';
import type { World } from './sequence-harness.ts';
import { ADMIN, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

const FRIDAY_10AM = '2026-12-11T15:00:00Z';

const dates = (year: number) => new Map(federalReserveHolidays(year).map((h) => [h.date, h.name]));

test('federal reserve holidays follow the observance rules', () => {
  const fixed = dates(2026);
  assert.deepEqual(
    [...fixed.keys()],
    [
      '2026-01-01',
      '2026-01-19',
      '2026-02-16',
      '2026-05-25',
      '2026-06-19',
      '2026-07-04',
      '2026-09-07',
      '2026-10-12',
      '2026-11-11',
      '2026-11-26',
      '2026-12-25',
    ],
  );
  assert.equal(fixed.get('2026-07-04'), 'Independence Day', 'a Saturday holiday is not moved');
  // 2027: Jan 1 Friday; Jun 19 Saturday; Jul 4 Sunday; Dec 25 Saturday.
  const next = dates(2027);
  assert.ok(next.has('2027-06-19'), 'Saturday stays on Saturday');
  assert.ok(next.has('2027-07-05'), 'Sunday July 4 moves to Monday');
  assert.ok(!next.has('2027-07-04'));
  assert.ok(next.has('2027-12-25'));
  assert.equal(next.get('2027-07-05'), 'Independence Day (observed)');
  // 2028: Jan 1 Saturday (not moved), Nov 11 Saturday, Dec 25 Monday.
  assert.ok(dates(2028).has('2028-01-01'));
  assert.ok(dates(2028).has('2028-11-11'));
  // 2022: Jan 1 Saturday; 2023: Jan 1 Sunday moves to Jan 2, Dec 25 Monday; Thanksgiving 4th Thursday.
  assert.ok(dates(2023).has('2023-01-02'));
  assert.ok(dates(2023).has('2023-11-23'));
  assert.ok(dates(2024).has('2024-05-27'), 'Memorial Day is the last Monday');
  assert.ok(dates(2025).has('2025-10-13'), 'Columbus Day is the second Monday');
});

test('business days skip a holiday', () => {
  const holidays = new Set(['2026-12-25']);
  assert.equal(addBusinessDays('2026-12-24', 1), '2026-12-25');
  assert.equal(addBusinessDays('2026-12-24', 1, holidays), '2026-12-28');
});

test('a sequence step is not scheduled on a holiday', async () => {
  const w = await world(FRIDAY_10AM);
  run(w.db, ADMIN, 'holiday.add', { date: '2026-12-14', name: 'Closed day' });
  const sequence = makeSequence(w, [0, 1]);
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(enrollmentOf(w, contact).next_send_at, '2026-12-15T13:00:00.000Z');
  w.clock.now = new Date('2026-12-14T15:00:00Z');
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(sendCalls(w.calls), 1, 'nothing goes out on the holiday');
});

test('holiday commands: admins only, add, duplicate, remove, federal for a year', () => {
  const db = freshDatabase();
  for (const actor of [MANAGER, BANKER]) {
    assert.equal(
      statusOf(() => run(db, actor, 'holiday.add', { date: '2026-12-24', name: 'Eve' })),
      403,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'holiday.addFederal', { year: 2026 })),
      403,
    );
  }
  const added = run(db, ADMIN, 'holiday.add', { date: '2026-12-24', name: 'Eve' });
  assert.equal(
    statusOf(() => run(db, ADMIN, 'holiday.add', { date: '2026-12-24', name: 'Again' })),
    409,
  );
  assert.equal(
    (run(db, ADMIN, 'holiday.addFederal', { year: 2026 }) as unknown as { added: number }).added,
    11,
  );
  assert.equal(
    (run(db, ADMIN, 'holiday.addFederal', { year: 2026 }) as unknown as { added: number }).added,
    0,
  );
  run(db, ADMIN, 'holiday.remove', { id: added.id }, added.version);
  assert.equal(db.prepare('SELECT count(*) AS n FROM holidays').get()?.n, 11);
});

test('the holidays page lists them and an admin adds the federal set', async () => {
  const harness = await start();
  const session = sessionFor(harness, ADMIN);
  const headers = {
    cookie: session.cookie,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/x-www-form-urlencoded',
  };
  const sent = await fetch(`${harness.base}/admin/holidays/federal`, {
    method: 'POST',
    redirect: 'manual',
    headers,
    body: new URLSearchParams({
      _csrf: session.csrf,
      idempotencyKey: randomUUID(),
      year: '2027',
    }).toString(),
  });
  assert.equal(sent.status, 303);
  const text = await (
    await fetch(`${harness.base}/admin/holidays`, { headers: { cookie: session.cookie } })
  ).text();
  assert.match(text, /2027-07-05/);
  assert.match(text, /Independence Day \(observed\)/);
  assert.match(text, /Add US Federal Reserve holidays for/);
  const other = sessionFor(harness, BANKER);
  const refused = await fetch(`${harness.base}/admin/holidays`, {
    headers: { cookie: other.cookie },
    redirect: 'manual',
  });
  assert.equal(refused.status, 403);
  harness.server.close();
});

test('classifyInbound reads the deterministic signals', () => {
  const base = { from: { address: 'a@b.test' }, subject: 'Hi', body: '', headers: {} };
  assert.equal(classifyInbound(base), 'normal');
  assert.equal(classifyInbound({ ...base, from: { address: 'MAILER-DAEMON@x.test' } }), 'bounce');
  assert.equal(classifyInbound({ ...base, subject: 'Undeliverable: Hi' }), 'bounce');
  assert.equal(classifyInbound({ ...base, subject: 'Mail delivery failed: returning' }), 'bounce');
  assert.equal(
    classifyInbound({ ...base, headers: { 'auto-submitted': 'auto-replied' } }),
    'auto_reply',
  );
  assert.equal(classifyInbound({ ...base, headers: { 'auto-submitted': 'no' } }), 'normal');
  assert.equal(classifyInbound({ ...base, headers: { precedence: 'auto_reply' } }), 'auto_reply');
  assert.equal(classifyInbound({ ...base, subject: 'Out of Office: Hi' }), 'auto_reply');
  assert.equal(classifyInbound({ ...base, subject: 'Auto: gone' }), 'auto_reply');
});

type Incoming = {
  from: string;
  subject: string;
  body?: string;
  headers?: Record<string, string>;
};

function deliver(w: World, user: string, message: Incoming): void {
  const connection = w.db
    .prepare("SELECT id FROM mail_connections WHERE user_id = ? AND status = 'active'")
    .get(user) as { id: string };
  const stamp = new Date(w.clock.now.getTime() + 60_000).toISOString();
  runCommand(w.db, MAIL_ACTOR, {
    command: 'mail.storeMessages',
    idempotencyKey: randomUUID(),
    input: {
      connectionId: connection.id,
      folder: 'inbox',
      deltaLink: 'https://graph.microsoft.com/v1.0/delta-token',
      nextLink: null,
      staffDomains: [],
      messages: [
        {
          graphId: randomUUID(),
          internetMessageId: `<${randomUUID()}@in.test>`,
          conversationId: null,
          subject: message.subject,
          from: { address: message.from, name: null },
          to: [],
          cc: [],
          sentAt: stamp,
          receivedAt: stamp,
          body: message.body ?? '',
          categories: [],
          isDraft: false,
          isInvitation: false,
          headers: message.headers ?? {},
        },
      ],
    },
  });
}

function flaggedCount(w: World): number {
  const row = w.db
    .prepare('SELECT count(*) AS n FROM contact_methods WHERE bounced_at IS NOT NULL')
    .get() as { n: number };
  return row.n;
}

function addressOf(w: World, contactId: string): string {
  return (
    w.db
      .prepare(
        "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
      )
      .get(contactId) as { v: string }
  ).v;
}

async function firstStepSent(w: World, contact: string) {
  const sequence = makeSequence(w, [0, 1]);
  enroll(w, sequence, [contact]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  const send = w.db
    .prepare(
      `SELECT s.internet_message_id AS id FROM sequence_sends s
       JOIN sequence_enrollments e ON e.id = s.enrollment_id WHERE e.contact_id = ?`,
    )
    .get(contact) as { id: string };
  return { sequence, messageId: send.id };
}

test('a delivery failure report stops the enrollment as bounced and flags the address', async () => {
  const w = await world(FRIDAY_10AM);
  const contact = contactAt(w, 20);
  const { sequence, messageId } = await firstStepSent(w, contact);
  deliver(w, w.priya.id, {
    from: 'MAILER-DAEMON@mail.example.test',
    subject: 'Undeliverable: Touch 1',
    body: 'Your message could not be delivered. 123-45-6789',
    headers: { references: messageId },
  });
  const after = enrollmentOf(w, contact);
  assert.equal(after.status, 'stopped');
  assert.equal(after.stop_reason, 'bounced');
  const flagged = w.db
    .prepare('SELECT bounced_at FROM contact_methods WHERE contact_id = ? AND kind = ?')
    .get(contact, 'email') as { bounced_at: string | null };
  assert.ok(flagged.bounced_at);
  const stored = w.db
    .prepare("SELECT count(*) AS n FROM mail_messages WHERE subject LIKE 'Undeliverable%'")
    .get() as { n: number };
  assert.equal(stored.n, 0, 'the report is never stored');
  const stopNote = w.db
    .prepare(
      `SELECT count(*) AS n FROM activities a JOIN activity_links l ON l.activity_id = a.id
       WHERE l.contact_id = ? AND a.subject = 'Sequence stopped: bounced'`,
    )
    .get(contact) as { n: number };
  assert.equal(stopNote.n, 1);
  const plan = planEnrollment(w.db, sequence, w.priya, [contact]);
  assert.equal(plan[0]!.skip, 'Email bounced');
  const again = enroll(w, sequence, [contact]);
  assert.equal(again.enrolled, 0);
});

test('a report that names the recipient in its body stops the enrollment', async () => {
  const w = await world(FRIDAY_10AM);
  const contact = contactAt(w, 21);
  await firstStepSent(w, contact);
  deliver(w, w.priya.id, {
    from: 'postmaster@mail.example.test',
    subject: 'Delivery Status Notification (Failure)',
    body: `Delivery to ${addressOf(w, contact).toUpperCase()} failed.`,
  });
  assert.equal(enrollmentOf(w, contact).stop_reason, 'bounced');
});

test('a report that references nothing of ours is ignored', async () => {
  const w = await world(FRIDAY_10AM);
  const contact = contactAt(w, 22);
  await firstStepSent(w, contact);
  const before = flaggedCount(w);
  deliver(w, w.priya.id, {
    from: 'mailer-daemon@mail.example.test',
    subject: 'Undeliverable: something else',
    body: 'Could not deliver to someone-else@nowhere.test',
    headers: { 'in-reply-to': '<unknown@x.test>' },
  });
  assert.equal(enrollmentOf(w, contact).status, 'active');
  assert.equal(flaggedCount(w), before);
});

test("another banker's mailbox cannot bounce a banker's enrollment", async () => {
  const w = await world(FRIDAY_10AM);
  const contact = contactAt(w, 23);
  const { messageId } = await firstStepSent(w, contact);
  const tomConnection = w.db
    .prepare("SELECT 1 FROM mail_connections WHERE user_id = ? AND status = 'active'")
    .get(w.tom.id);
  if (tomConnection) {
    deliver(w, w.tom.id, {
      from: 'mailer-daemon@x.test',
      subject: 'Undeliverable: Touch 1',
      headers: { references: messageId },
    });
    assert.equal(enrollmentOf(w, contact).status, 'active');
  }
  assert.equal(tomConnection, undefined, 'only Priya is connected, so only her mailbox can bounce');
});

test('an out-of-office reply never stops, a real reply does', async () => {
  const w = await world(FRIDAY_10AM);
  const away = contactAt(w, 20);
  const talker = contactAt(w, 21);
  const sequence = makeSequence(w, [0, 1]);
  enroll(w, sequence, [away, talker]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  deliver(w, w.priya.id, {
    from: addressOf(w, away),
    subject: 'Out of Office: Touch 1',
    body: 'Away',
  });
  deliver(w, w.priya.id, {
    from: addressOf(w, talker),
    subject: 'Re: Touch 1',
    body: 'Sounds good',
  });
  w.clock.now = new Date('2026-12-14T13:30:00Z');
  makeDue(w);
  await runSequences(w.db, w.deps);
  assert.equal(enrollmentOf(w, talker).stop_reason, 'replied');
  assert.equal(enrollmentOf(w, away).status, 'completed');
  const note = w.db
    .prepare(
      `SELECT count(*) AS n FROM activities a JOIN activity_links l ON l.activity_id = a.id
       WHERE l.contact_id = ? AND a.subject = 'Out of office reply'`,
    )
    .get(away) as { n: number };
  assert.equal(note.n, 1);
});

test('the demo shows an out-of-office reply that stays active and a bounce', async () => {
  const db = (await world()).db;
  const reasons = db
    .prepare("SELECT stop_reason FROM sequence_enrollments WHERE status = 'stopped'")
    .all() as { stop_reason: string }[];
  assert.deepEqual(reasons.map((row) => row.stop_reason).sort(), ['bounced', 'replied']);
  const notes = db
    .prepare("SELECT count(*) AS n FROM activities WHERE subject = 'Out of office reply'")
    .get() as { n: number };
  assert.equal(notes.n, 1);
});

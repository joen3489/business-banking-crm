import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSequences } from '../src/sequences/runner.ts';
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

test('a contact is in a sequence once; the second try is skipped', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0]);
  const contact = contactAt(w, 20);
  assert.deepEqual(
    { ...enroll(w, sequence, [contact]) },
    { id: sequence, version: 1, enrolled: 1, skipped: 0 },
  );
  assert.equal(enroll(w, sequence, [contact, contact]).enrolled, 0);
  const rows = w.db
    .prepare('SELECT count(*) AS n FROM sequence_enrollments WHERE sequence_id = ?')
    .get(sequence) as { n: number };
  assert.equal(rows.n, 1);
  assert.throws(() =>
    w.db
      .prepare(
        `INSERT INTO sequence_enrollments (id, sequence_id, contact_id, email, enrolled_by, status, started_at, created_at, updated_at)
         SELECT 'dup', sequence_id, contact_id, email, enrolled_by, 'active', started_at, created_at, updated_at FROM sequence_enrollments`,
      )
      .run(),
  );
});

test('sending off, a runner pass sends nothing', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0]);
  enroll(w, sequence, [contactAt(w, 20)]);
  makeDue(w);
  await runSequences(w.db, { ...w.deps, send: false });
  assert.equal(sendCalls(w.calls), 0);
});

test('a personal sequence and its enrollments belong to one banker; analysts cannot enroll', async () => {
  const w = await world(FRIDAY_10AM);
  const mine = run(w.db, w.priya, 'sequence.create', { name: 'Mine', scope: 'personal' }).id;
  const templateId = w.template('Own', 'Hi {{contact.first_name}}', 'Body');
  run(w.db, w.priya, 'sequenceStep.add', { sequenceId: mine, templateId, delayBusinessDays: 0 });
  const contact = contactAt(w, 20);
  enroll(w, mine, [contact]);
  const enrollment = enrollmentOf(w, contact);
  assert.equal(
    statusOf(() =>
      run(w.db, w.tom, 'sequence.enroll', { sequenceId: mine, contactIds: [contact] }),
    ),
    404,
  );
  assert.equal(
    statusOf(() => run(w.db, w.tom, 'sequenceEnrollment.stop', { id: enrollment.id }, 1)),
    404,
  );
  assert.equal(
    statusOf(() => run(w.db, w.marcus, 'sequenceEnrollment.stop', { id: enrollment.id }, 1)),
    404,
  );
  assert.equal(
    statusOf(() =>
      run(w.db, w.lena, 'sequence.enroll', { sequenceId: mine, contactIds: [contact] }),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(w.db, w.tom, 'sequenceStep.add', { sequenceId: mine, templateId, delayBusinessDays: 1 }),
    ),
    404,
  );
  run(w.db, w.priya, 'sequenceEnrollment.stop', { id: enrollment.id }, 1);
  assert.equal(enrollmentOf(w, contact).stop_reason, 'unenrolled');
});

test('steps cannot change while people are in the sequence, and a template with an unknown field blocks enrolling', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0]);
  enroll(w, sequence, [contactAt(w, 20)]);
  const templateId = w.template('More', 'Hi', 'Body');
  assert.equal(
    statusOf(() =>
      run(w.db, w.marcus, 'sequenceStep.add', {
        sequenceId: sequence,
        templateId,
        delayBusinessDays: 2,
      }),
    ),
    409,
  );
  const broken = run(w.db, w.marcus, 'sequence.create', { name: 'Broken', scope: 'shared' }).id;
  const bad = w.template('Bad', 'Hi {{contact.nickname}}', 'Body');
  run(w.db, w.marcus, 'sequenceStep.add', {
    sequenceId: broken,
    templateId: bad,
    delayBusinessDays: 0,
  });
  assert.equal(
    statusOf(() => enroll(w, broken, [contactAt(w, 21)])),
    400,
  );
  assert.equal(
    statusOf(() =>
      run(w.db, w.marcus, 'sequenceStep.add', {
        sequenceId: broken,
        templateId,
        delayBusinessDays: 0,
      }),
    ),
    400,
  );
});

test('the demo seeds a three-touch shared sequence with one broker stopped as replied', async () => {
  const w = await world(FRIDAY_10AM);
  const steps = w.db
    .prepare(
      `SELECT delay_business_days AS d FROM sequence_steps s JOIN sequences q ON q.id = s.sequence_id
       WHERE q.name = 'Broker intro, 3 touches' ORDER BY position`,
    )
    .all() as { d: number }[];
  assert.deepEqual(
    steps.map((step) => step.d),
    [0, 3, 4],
  );
  const rows = w.db
    .prepare(
      `SELECT e.status, e.stop_reason FROM sequence_enrollments e
       JOIN sequences q ON q.id = e.sequence_id
       WHERE q.name = 'Broker intro, 3 touches' ORDER BY e.created_at, e.id`,
    )
    .all() as { status: string; stop_reason: string | null }[];
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((row) => row.stop_reason === 'replied').length, 1);
});

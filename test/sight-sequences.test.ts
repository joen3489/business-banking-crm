import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { ROOT_UNIT_ID } from '../src/auth/sight.ts';
import { usableSequences } from '../src/http/pages/sequence-data.ts';
import { contactSequencePanel, dealSequencePanel } from '../src/http/pages/sequence-panels.ts';
import { runSequences, sweepStops } from '../src/sequences/runner.ts';
import { addContact } from './deal-helpers.ts';
import { count, run, statusOf } from './helpers.ts';
import {
  contactAt,
  enroll,
  enrollmentOf,
  makeDue,
  makeSequence,
  world,
} from './sequence-harness.ts';
import {
  addMember,
  addUnit,
  buildTeams,
  crawl,
  steadyLogClock,
  unguardedSql,
} from './sight-harness.ts';
import type { Page, TeamsFixture } from './sight-harness.ts';

const FRIDAY_10AM = '2026-12-11T15:00:00Z';
const NOW = '2026-12-09T00:00:00.000Z';
const UNVERSIONED = new Set(['sequenceStep.add', 'sequence.enroll']);
const PANEL = { sequencesOn: true };

type Fixture = TeamsFixture & {
  contactId: string;
  otherId: string;
  sequences: { north: string; south: string; east: string };
  enrollments: { north: string; east: string };
};

function connect(fixture: TeamsFixture, actor: Actor): void {
  fixture.db
    .prepare(
      `INSERT INTO mail_connections (id, user_id, mailbox, entra_oid, status, connected_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run(randomUUID(), actor.id, `${actor.id}@cu.example`, actor.id, NOW, NOW, NOW);
}

function addPerson(fixture: TeamsFixture, name: string, address: string): string {
  const contactId = addContact(fixture.db, name);
  fixture.db
    .prepare(
      `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, is_primary, created_at, updated_at)
       VALUES (?, ?, 'email', ?, ?, 1, ?, ?)`,
    )
    .run(randomUUID(), contactId, address, address, NOW, NOW);
  return contactId;
}

/** A ready shared sequence made by `manager`: one step over a fresh shared template. */
function sharedSequence(
  fixture: TeamsFixture,
  manager: Actor,
  name: string,
  reuseTemplate?: string,
): string {
  const { db } = fixture;
  const sequence = run(db, manager, 'sequence.create', { name, scope: 'shared' });
  const template =
    reuseTemplate ??
    run(db, manager, 'emailTemplate.create', {
      name: `${name} template`,
      subject: 'Hello {{contact.first_name}}',
      body: 'Hi {{contact.first_name}}.',
      scope: 'shared',
    }).id;
  run(db, manager, 'sequenceStep.add', {
    sequenceId: sequence.id,
    templateId: template,
    delayBusinessDays: 0,
  });
  return sequence.id;
}

function enrollIn(db: TeamsFixture['db'], actor: Actor, sequenceId: string, contactId: string) {
  return run(db, actor, 'sequence.enroll', { sequenceId, contactIds: [contactId] });
}

function enrollmentIn(fixture: TeamsFixture, sequenceId: string): string {
  const row = fixture.db
    .prepare('SELECT id FROM sequence_enrollments WHERE sequence_id = ?')
    .get(sequenceId) as { id: string };
  return row.id;
}

function build(): Fixture {
  const base = buildTeams();
  const { db, actors } = base;
  for (const actor of [actors.northBanker, actors.southBanker, actors.eastBanker]) {
    connect(base, actor);
  }
  const contactId = addPerson(base, 'Shared Person', 'shared.person@example.test');
  const otherId = addPerson(base, 'Other Person', 'other.person@example.test');
  const sequences = {
    north: sharedSequence(base, actors.northManager, 'North touch'),
    south: sharedSequence(base, actors.northManager, 'South touch'),
    east: sharedSequence(base, actors.eastManager, 'East secret touch'),
  };
  enrollIn(db, actors.northBanker, sequences.north, contactId);
  enrollIn(db, actors.eastBanker, sequences.east, contactId);
  const enrollments = {
    north: enrollmentIn(base, sequences.north),
    east: enrollmentIn(base, sequences.east),
  };
  return { ...base, contactId, otherId, sequences, enrollments };
}

function paths(fixture: Fixture): string[] {
  const { sequences } = fixture;
  return [
    '/sequences',
    '/admin/sequences',
    `/sequences/${sequences.north}`,
    `/sequences/${sequences.north}?status=active`,
    `/sequences/${sequences.south}`,
    `/sequences/${sequences.east}`,
    `/contacts/${fixture.contactId}`,
    `/deals/${fixture.deals.north}`,
    '/',
  ];
}

function steady(text: string): string {
  const tokensBlank = text
    .replace(/(name="(?:_csrf|idempotencyKey)" value=")[^"]*/g, '$1')
    .replace(/suggest-(\w+)-\d+/g, 'suggest-$1');
  return steadyLogClock(tokensBlank);
}

async function fetchAll(fixture: Fixture, viewer: Actor): Promise<Record<string, Page>> {
  const pages = await crawl(fixture.db, viewer, paths(fixture));
  for (const page of Object.values(pages)) {
    page.text = steady(page.text);
  }
  return pages;
}

function eastChanges(fixture: Fixture): void {
  const { db, actors, sequences, contactId } = fixture;
  const shared = db
    .prepare('SELECT template_id FROM sequence_steps WHERE sequence_id = ?')
    .get(sequences.east) as { template_id: string };
  const extra = sharedSequence(
    fixture,
    actors.eastManager,
    'East second touch',
    shared.template_id,
  );
  const settings = { dailyLimit: 20, windowStart: '09:00', windowEnd: '16:00' };
  const rename = { id: sequences.east, name: 'East renamed', ...settings };
  run(db, actors.eastManager, 'sequence.update', rename, 1);
  enrollIn(db, actors.eastBanker, extra, fixture.otherId);
  enrollIn(db, actors.eastBanker, extra, contactId);
  run(db, actors.eastBanker, 'sequence.create', { name: 'East mine', scope: 'personal' });
}

test('a North viewer sees byte-identical sequence pages whatever East does', async () => {
  const fixture = build();
  const { actors } = fixture;
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = new Map<string, Record<string, Page>>();
  for (const viewer of viewers) {
    before.set(viewer.id, await fetchAll(fixture, viewer));
  }
  eastChanges(fixture);
  for (const viewer of viewers) {
    assert.deepEqual(await fetchAll(fixture, viewer), before.get(viewer.id));
  }
  const list = before.get(actors.northManager.id)!['/admin/sequences']!;
  assert.match(list.text, /North touch/);
  assert.match(list.text, /South touch/);
  assert.doesNotMatch(list.text, /\bEast\b/);
  const contact = before.get(actors.northBanker.id)![`/contacts/${fixture.contactId}`]!;
  assert.match(contact.text, /North touch/);
  assert.doesNotMatch(contact.text, /\bEast\b/);
});

test('positive control: a South change does reach North pages', async () => {
  const fixture = build();
  const { db, units, actors } = fixture;
  const before = await fetchAll(fixture, actors.northManager);
  const southManager = addMember(db, 'south-manager', 'manager', units.south);
  sharedSequence(fixture, southManager, 'South only touch');
  const after = await fetchAll(fixture, actors.northManager);
  assert.notDeepEqual(after['/admin/sequences'], before['/admin/sequences']);
  assert.match(after['/admin/sequences']!.text, /South only touch/);
});

test('an East sequence answers 404 outside its wall, like a missing one', async () => {
  const { db, actors, sequences } = build();
  const missing = '00000000-0000-4000-8000-0000000000aa';
  const pages = await crawl(db, actors.northManager, [
    `/sequences/${sequences.east}`,
    `/sequences/${missing}`,
  ]);
  const shown = (id: string) => pages[`/sequences/${id}`]!.text.replaceAll(id, 'ID');
  assert.equal(pages[`/sequences/${sequences.east}`]!.status, 404);
  assert.equal(shown(sequences.east), shown(missing));
  const east = await crawl(db, actors.eastManager, [`/sequences/${sequences.east}`]);
  assert.equal(east[`/sequences/${sequences.east}`]!.status, 200);
});

test('commands on East sequences and enrollments are 404 for North, with no audit row', () => {
  const { db, actors, sequences, enrollments, contactId } = build();
  const audits = count(db, 'audit_log');
  const settings = { name: 'x', dailyLimit: 5, windowStart: '08:00', windowEnd: '17:00' };
  const step = db
    .prepare('SELECT id, template_id FROM sequence_steps WHERE sequence_id = ?')
    .get(sequences.east) as { id: string; template_id: string };
  const add = { sequenceId: sequences.east, templateId: step.template_id, delayBusinessDays: 1 };
  const attempts: Array<[string, Record<string, unknown>]> = [
    ['sequence.update', { id: sequences.east, ...settings }],
    ['sequence.archive', { id: sequences.east }],
    ['sequenceStep.add', add],
    ['sequenceStep.move', { id: step.id, direction: 'down' }],
    ['sequenceStep.remove', { id: step.id }],
    ['sequence.enroll', { sequenceId: sequences.east, contactIds: [contactId] }],
    ['sequenceEnrollment.pause', { id: enrollments.east }],
    ['sequenceEnrollment.stop', { id: enrollments.east }],
  ];
  for (const actor of [actors.northBanker, actors.northManager]) {
    for (const [name, input] of attempts) {
      assert.equal(
        statusOf(() => run(db, actor, name, input, UNVERSIONED.has(name) ? undefined : 1)),
        404,
        name,
      );
    }
  }
  assert.equal(count(db, 'audit_log'), audits);
});

test('enrolling against an East deal is 404 for North', () => {
  const fixture = build();
  const { db, actors, sequences, deals } = fixture;
  const other = addPerson(fixture, 'Another Person', 'another@example.test');
  const input = { sequenceId: sequences.north, contactIds: [other], dealId: deals.east };
  const status = statusOf(() => run(db, actors.northBanker, 'sequence.enroll', input));
  assert.equal(status, 404);
  assert.equal(count(db, 'sequence_enrollments'), 2);
});

test('another team may reuse a shared sequence name without learning it was taken', () => {
  const { db, actors } = build();
  const input = { name: 'East secret touch', scope: 'shared' };
  assert.equal(
    statusOf(() => run(db, actors.northManager, 'sequence.create', input)),
    0,
  );
  assert.equal(
    statusOf(() => run(db, actors.northManager, 'sequence.create', input)),
    409,
  );
});

test('the pickers and panels list only sequences and enrollments the viewer sees', () => {
  const { db, actors, contactId, deals } = build();
  const names = (viewer: Actor) => usableSequences(db, viewer).map(([, name]) => name);
  assert.deepEqual(names(actors.northBanker), ['North touch', 'South touch']);
  assert.deepEqual(names(actors.eastBanker), ['East secret touch']);
  const contactPanel = String(contactSequencePanel(db, actors.northBanker, contactId, PANEL));
  assert.match(contactPanel, /North touch/);
  assert.doesNotMatch(contactPanel, /\bEast\b/);
  const dealPanel = String(dealSequencePanel(db, actors.northBanker, deals.north, PANEL));
  assert.doesNotMatch(dealPanel, /\bEast\b/);
});

test('every sequence read carries the sight marker', async () => {
  const fixture = build();
  const { db, actors } = fixture;
  const found = await unguardedSql(db, async () => {
    await fetchAll(fixture, actors.northBanker);
    await fetchAll(fixture, actors.northManager);
    contactSequencePanel(db, actors.northBanker, fixture.contactId, PANEL);
  });
  assert.deepEqual(found, []);
});

test('the runner still sends for a sender in a walled team', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0, 1]);
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  const east = addUnit(w.db, 'East', ROOT_UNIT_ID, true);
  w.db.prepare('UPDATE users SET unit_id = ? WHERE id = ?').run(east, w.priya.id);
  w.db.prepare('UPDATE sequence_enrollments SET unit_id = ?').run(east);
  makeDue(w);
  const summary = await runSequences(w.db, w.deps);
  assert.equal(summary.sent, 1);
  assert.equal(enrollmentOf(w, contact).current_step, 2);
});

test('a meeting in a team the sender cannot see does not stop their enrollment', async () => {
  const w = await world(FRIDAY_10AM);
  const sequence = makeSequence(w, [0, 1]);
  const contact = contactAt(w, 20);
  enroll(w, sequence, [contact]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  const east = addUnit(w.db, 'East', ROOT_UNIT_ID, true);
  const setUnit = w.db.prepare('UPDATE users SET unit_id = ? WHERE id = ?');
  setUnit.run(east, w.tom.id);
  const meeting = { kind: 'meeting', contactId: contact };
  run(w.db, w.tom, 'activity.log', { ...meeting, subject: 'Walled meeting' });
  sweepStops(w.db, w.clock.now);
  assert.equal(enrollmentOf(w, contact).status, 'active');
  setUnit.run(ROOT_UNIT_ID, w.tom.id);
  run(w.db, w.tom, 'activity.log', { ...meeting, subject: 'Open meeting' });
  sweepStops(w.db, w.clock.now);
  assert.equal(enrollmentOf(w, contact).stop_reason, 'meeting');
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { assertOutcomeVisible } from '../src/auth/scope.ts';
import { loadSight } from '../src/auth/sight.ts';
import { insertActivity, linkActivity } from '../src/commands/activity-store.ts';
import { linkContacts } from '../src/commands/mail-store.ts';
import { SEQUENCE_ACTOR } from '../src/commands/sequence-store.ts';
import { onlyOpenDeal, mailboxSight } from '../src/mail/match.ts';
import { ADMIN, run, statusOf } from './helpers.ts';
import { addLink, addUnit } from './sight-harness.ts';
import { startClient } from './sight-client.ts';
import { buildWorld } from './sight-world.ts';
import type { World } from './sight-world.ts';

const NOW = '2026-12-09T10:00:00.000Z';
const MAIL_ACTOR: Actor = { id: 'system:mail', name: 'Mail sync', role: 'admin' };

function unitOf(db: DatabaseSync, activityId: string): string {
  const row = db.prepare('SELECT unit_id FROM activities WHERE id = ?').get(activityId) as {
    unit_id: string;
  };
  return row.unit_id;
}

/** A logged email stamped with the mailbox owner's unit, linked to a contact only. */
function loggedEmail(world: World, subject: string): string {
  const { db, units, otherContactId } = world;
  return insertActivity(db, MAIL_ACTOR, NOW, {
    kind: 'email',
    subject,
    body: `${subject} excerpt`,
    origin: 'outlook',
    linkSource: 'participant',
    unitId: units.east,
    targets: { contactId: otherContactId },
  });
}

test('finding 1: a system stop note stays in the enrollment’s team', async () => {
  const world = buildWorld();
  const { db, actors, units, work, contactId } = world;
  const input = { id: work.east.enrollment, reason: 'replied', at: NOW };
  run(db, SEQUENCE_ACTOR, 'sequenceEnrollment.autoStop', input);
  const note = db
    .prepare("SELECT id, unit_id FROM activities WHERE subject LIKE 'Sequence stopped%'")
    .get() as { id: string; unit_id: string };
  assert.equal(note.unit_id, units.east);
  const client = await startClient(db);
  try {
    const page = await client.get(actors.northBanker, `/contacts/${contactId}`);
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes('Sequence stopped'));
    assert.ok(!page.text.includes('East touch'));
  } finally {
    client.close();
  }
});

test('finding 2: an email linked to another team’s deal keeps its team', async () => {
  const world = buildWorld();
  const { db, actors, units, work, otherContactId } = world;
  addLink(db, units.east, units.north, 'share');
  run(db, actors.northBanker, 'dealContact.add', {
    dealId: work.north.deal,
    contactId: otherContactId,
    role: 'decision_maker',
  });
  const email = loggedEmail(world, 'ZZEast workout mail');
  const sight = mailboxSight(db, actors.eastBanker.id);
  assert.equal(onlyOpenDeal(db, otherContactId, sight), work.north.deal);
  const state = { db, actor: MAIL_ACTOR, now: NOW, userId: actors.eastBanker.id, related: [] };
  linkContacts(state, email, [otherContactId]);
  const linked = db
    .prepare('SELECT 1 FROM activity_links WHERE activity_id = ? AND deal_id = ?')
    .get(email, work.north.deal);
  assert.ok(linked);
  assert.equal(unitOf(db, email), units.east);
  const client = await startClient(db);
  try {
    const page = await client.get(actors.southBanker, `/contacts/${otherContactId}`);
    assert.ok(!page.text.includes('ZZEast workout mail'));
  } finally {
    client.close();
  }
});

test('finding 2: a note logged by hand still follows its first deal link', () => {
  const world = buildWorld();
  const { db, actors, units, work, companyId } = world;
  const note = run(db, actors.northBanker, 'activity.log', {
    kind: 'note',
    subject: 'Hands over',
    companyId,
    dealId: work.north.deal,
  });
  assert.equal(unitOf(db, note.id), units.north);
});

test('finding 3: an own-mailbox viewer cannot link another team’s email to a deal', () => {
  const world = buildWorld();
  const { db, actors, units, work } = world;
  const email = loggedEmail(world, 'East secret mail');
  const message = randomUUID();
  db.prepare(
    `INSERT INTO mail_messages (id, internet_message_id, sent_at, from_address, subject, body_text, created_at)
     VALUES (?, '<m1>', ?, 'x@example.test', 'East secret mail', 'body', ?)`,
  ).run(message, NOW, NOW);
  db.prepare('UPDATE activities SET mail_message_id = ? WHERE id = ?').run(message, email);
  const connection = db
    .prepare('SELECT id FROM mail_connections WHERE user_id = ?')
    .get(actors.northBanker.id) as { id: string };
  db.prepare(
    `INSERT INTO mail_sightings (connection_id, graph_id, folder, message_id, seen_at)
     VALUES (?, 'g1', 'inbox', ?, ?)`,
  ).run(connection.id, message, NOW);
  const status = statusOf(() =>
    run(db, actors.northBanker, 'activity.link', { id: email, dealId: work.north.deal }),
  );
  assert.equal(status, 404);
  assert.equal(unitOf(db, email), units.east);
  const links = db
    .prepare(
      'SELECT count(*) AS n FROM activity_links WHERE activity_id = ? AND deal_id IS NOT NULL',
    )
    .get(email) as { n: number };
  assert.equal(links.n, 0);
});

test('finding 4: a deal handed off takes only the notes whose first deal link is that deal', () => {
  const world = buildWorld();
  const { db, actors, units, work, companyId } = world;
  const note = run(db, actors.northBanker, 'activity.log', {
    kind: 'note',
    subject: 'North first',
    companyId,
    dealId: work.north.deal,
  });
  const nested = { actor: MAIL_ACTOR, now: NOW };
  linkActivity(db, nested.actor, nested.now, note.id, 'dealId', work.south.deal, 'manual');
  const own = run(db, actors.southBanker, 'activity.log', {
    kind: 'note',
    subject: 'South first',
    companyId,
    dealId: work.south.deal,
  });
  const email = loggedEmail(world, 'North mailbox mail');
  db.prepare('UPDATE activities SET unit_id = ? WHERE id = ?').run(units.north, email);
  linkActivity(db, nested.actor, nested.now, email, 'dealId', work.south.deal, 'participant');
  db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.east, work.south.deal);
  assert.equal(unitOf(db, note.id), units.north);
  assert.equal(unitOf(db, email), units.north);
  assert.equal(unitOf(db, own.id), units.east);
});

test('finding 5: unit.move refuses to make linked teams ancestor and descendant', () => {
  const { db, units } = buildWorld();
  const blocked = addUnit(db, 'Blocked', units.root);
  const parent = addUnit(db, 'Parent', units.root);
  const child = addUnit(db, 'Child', parent);
  addLink(db, blocked, child, 'block');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.move', { id: blocked, parentId: child }, 1)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.move', { id: child, parentId: blocked }, 1)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.move', { id: parent, parentId: blocked }, 1)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.move', { id: blocked, parentId: units.north }, 1)),
    0,
  );
});

test('finding 6: a derived snapshot with no parent column is not visible', () => {
  const { db, actors } = buildWorld();
  const sight = loadSight(db, actors.northBanker);
  const entry = (after: unknown) => ({
    recordType: 'deal_contact',
    recordId: 'x',
    before: null,
    after,
  });
  assert.throws(
    () => assertOutcomeVisible(db, sight, entry({ contact_id: 'c' }), false),
    /not found/,
  );
});

test('finding 6: dealContact snapshots carry the deal id', () => {
  const { db, actors, work, contactId } = buildWorld();
  const link = { dealId: work.north.deal, contactId, role: 'decision_maker' };
  run(db, actors.northBanker, 'dealContact.add', link);
  run(db, actors.northBanker, 'dealContact.remove', link);
  const rows = db
    .prepare(
      `SELECT before_json, after_json FROM audit_log WHERE record_type = 'deal_contact' ORDER BY id DESC LIMIT 2`,
    )
    .all() as { before_json: string | null; after_json: string | null }[];
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const snapshot = JSON.parse(row.after_json ?? row.before_json ?? '{}') as Record<
      string,
      unknown
    >;
    assert.equal(snapshot.deal_id, work.north.deal);
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROOT_UNIT_ID } from '../src/auth/sight.ts';
import { addDealFor, addMember, addUnit } from './sight-harness.ts';
import { addCompany } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

function create(db: ReturnType<typeof freshDatabase>, name: string, parentId: string) {
  return run(db, ADMIN, 'unit.create', { name, parentId });
}

const unitOf = (db: ReturnType<typeof freshDatabase>, table: string, id: string) =>
  (db.prepare(`SELECT unit_id FROM ${table} WHERE id = ?`).get(id) as { unit_id: string }).unit_id;

test('only admins run the team commands', () => {
  const db = freshDatabase();
  const north = create(db, 'North', ROOT_UNIT_ID);
  for (const actor of [MANAGER, BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'unit.create', { name: 'X', parentId: ROOT_UNIT_ID })),
      403,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'unit.rename', { id: north.id, name: 'Y' }, 1)),
      403,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'user.setUnit', { id: BANKER.id, unitId: north.id }, 1)),
      403,
    );
  }
});

test('create, rename, move, wall and sibling names', () => {
  const db = freshDatabase();
  const north = create(db, 'North', ROOT_UNIT_ID);
  const south = create(db, 'South', ROOT_UNIT_ID);
  assert.equal(
    statusOf(() => create(db, 'north', ROOT_UNIT_ID)),
    409,
  );
  const renamed = run(db, ADMIN, 'unit.rename', { id: south.id, name: 'Southern' }, 1);
  assert.equal(renamed.version, 2);
  run(db, ADMIN, 'unit.move', { id: south.id, parentId: north.id }, 2);
  const walled = run(db, ADMIN, 'unit.setSegregated', { id: north.id, segregated: true }, 1);
  assert.equal(walled.version, 2);
  assert.equal(
    db.prepare('SELECT segregated FROM units WHERE id = ?').get(north.id)?.segregated,
    1,
  );
});

test('the root is never walled, moved or archived', () => {
  const db = freshDatabase();
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.setSegregated', { id: ROOT_UNIT_ID, segregated: true }, 1)),
    400,
  );
  const other = create(db, 'North', ROOT_UNIT_ID);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.move', { id: ROOT_UNIT_ID, parentId: other.id }, 1)),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.archive', { id: ROOT_UNIT_ID }, 1)),
    400,
  );
});

test('a team cannot move under itself or its own sub-team', () => {
  const db = freshDatabase();
  const top = create(db, 'Top', ROOT_UNIT_ID);
  const middle = create(db, 'Middle', top.id);
  const bottom = create(db, 'Bottom', middle.id);
  for (const parentId of [top.id, middle.id, bottom.id]) {
    assert.equal(
      statusOf(() => run(db, ADMIN, 'unit.move', { id: top.id, parentId }, 1)),
      400,
    );
  }
});

test('depth is capped at six levels, counting the root', () => {
  const db = freshDatabase();
  let parent = ROOT_UNIT_ID;
  for (let level = 2; level <= 6; level += 1) {
    parent = create(db, `Level ${level}`, parent).id;
  }
  assert.equal(
    statusOf(() => create(db, 'Level 7', parent)),
    400,
  );
  const spare = create(db, 'Spare', ROOT_UNIT_ID);
  const child = create(db, 'Spare child', spare.id);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.move', { id: spare.id, parentId: parent }, 1)),
    400,
  );
  assert.ok(child.id);
});

test('a link joins sibling teams only, never a team and its ancestor', () => {
  const db = freshDatabase();
  const north = create(db, 'North', ROOT_UNIT_ID);
  const south = create(db, 'South', ROOT_UNIT_ID);
  const nested = create(db, 'Nested', north.id);
  for (const [unitAId, unitBId] of [
    [north.id, nested.id],
    [nested.id, north.id],
    [ROOT_UNIT_ID, north.id],
    [north.id, north.id],
  ]) {
    assert.equal(
      statusOf(() => run(db, ADMIN, 'unitLink.set', { unitAId, unitBId, effect: 'block' })),
      400,
    );
  }
  const link = run(db, ADMIN, 'unitLink.set', {
    unitAId: south.id,
    unitBId: nested.id,
    effect: 'block',
  });
  const changed = run(db, ADMIN, 'unitLink.set', {
    unitAId: nested.id,
    unitBId: south.id,
    effect: 'share',
  });
  assert.equal(changed.id, link.id);
  assert.equal(changed.version, 2);
  const stored = db.prepare('SELECT unit_a_id, unit_b_id, effect FROM unit_links').all();
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.effect, 'share');
  assert.ok(String(stored[0]?.unit_a_id) < String(stored[0]?.unit_b_id));
  run(db, ADMIN, 'unitLink.remove', { id: link.id }, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM unit_links').get()?.n, 0);
});

test('archive needs no active people and no open sub-teams; restore needs an open parent', () => {
  const db = freshDatabase();
  const north = create(db, 'North', ROOT_UNIT_ID);
  const nested = create(db, 'Nested', north.id);
  const worker = addMember(db, 'worker', 'banker', nested.id);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.archive', { id: nested.id }, 1)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.archive', { id: north.id }, 1)),
    409,
  );
  run(db, ADMIN, 'user.setUnit', { id: worker.id, unitId: ROOT_UNIT_ID }, 1);
  run(db, ADMIN, 'unit.archive', { id: nested.id }, 1);
  run(db, ADMIN, 'unit.archive', { id: north.id }, 1);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'unit.restore', { id: nested.id }, 2)),
    400,
  );
  run(db, ADMIN, 'unit.restore', { id: north.id }, 2);
  run(db, ADMIN, 'unit.restore', { id: nested.id }, 2);
  const archived = create(db, 'Gone', ROOT_UNIT_ID);
  run(db, ADMIN, 'unit.archive', { id: archived.id }, 1);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'user.setUnit', { id: worker.id, unitId: archived.id }, 2)),
    400,
  );
});

function seedBook() {
  const db = freshDatabase();
  const north = addUnit(db, 'North', ROOT_UNIT_ID);
  const south = addUnit(db, 'South', ROOT_UNIT_ID);
  const owner = addMember(db, 'owner', 'banker', north);
  const company = addCompany(db, 'Co');
  const deal = addDealFor(db, company, owner, 'Owned deal');
  const now = '2026-12-09T00:00:00.000Z';
  db.prepare(
    `INSERT INTO prospect_lists (id, name, owner_user_id, created_at, updated_at)
     VALUES ('list-1', 'Mine', ?, ?, ?)`,
  ).run(owner.id, now, now);
  db.prepare(
    `INSERT INTO tasks (id, title, type, owner_id, due_on, created_by, created_at, updated_at)
     VALUES ('task-free', 'Free', 'call', ?, '2027-01-01', ?, ?, ?)`,
  ).run(owner.id, owner.id, now, now);
  return { db, north, south, owner, deal };
}

test('user.setUnit moves personal items but leaves the book with the team by default', () => {
  const { db, north, south, owner, deal } = seedBook();
  assert.equal(unitOf(db, 'deals', deal), north);
  run(db, ADMIN, 'user.setUnit', { id: owner.id, unitId: south }, 1);
  assert.equal(unitOf(db, 'users', owner.id), south);
  assert.equal(unitOf(db, 'prospect_lists', 'list-1'), south);
  assert.equal(unitOf(db, 'tasks', 'task-free'), south);
  assert.equal(unitOf(db, 'deals', deal), north);
});

test('user.setUnit with moveBook hands over deals and audits each one', () => {
  const { db, south, owner, deal } = seedBook();
  run(db, ADMIN, 'user.setUnit', { id: owner.id, unitId: south, moveBook: true }, 1);
  assert.equal(unitOf(db, 'deals', deal), south);
  const audited = db
    .prepare('SELECT record_type FROM audit_log WHERE record_id IN (?, ?) ORDER BY record_type')
    .all(deal, owner.id) as { record_type: string }[];
  assert.ok(audited.some((row) => row.record_type === 'deal'));
  assert.ok(audited.some((row) => row.record_type === 'user'));
  assert.equal(
    statusOf(() => run(db, ADMIN, 'user.setUnit', { id: owner.id, unitId: south }, 2)),
    409,
  );
});

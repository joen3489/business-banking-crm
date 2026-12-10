import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Role } from '../src/auth/actor.ts';
import { ROOT_UNIT_ID, SYSTEM_SIGHT, computeSight, loadSight, sightOf } from '../src/auth/sight.ts';
import type { LinkRow, UnitRow } from '../src/auth/sight.ts';
import { ADMIN, BANKER } from './helpers.ts';
import { addLink, addMember, addUnit, buildTeams } from './sight-harness.ts';

/**
 * R (root)
 *   A            B            X (walled)
 *   A1, A2 (walled)           X1 (walled), X2
 */
const UNITS: UnitRow[] = [
  { id: 'R', parentId: null, segregated: false },
  { id: 'A', parentId: 'R', segregated: false },
  { id: 'A1', parentId: 'A', segregated: false },
  { id: 'A2', parentId: 'A', segregated: true },
  { id: 'B', parentId: 'R', segregated: false },
  { id: 'X', parentId: 'R', segregated: true },
  { id: 'X1', parentId: 'X', segregated: true },
  { id: 'X2', parentId: 'X', segregated: false },
];
const OPEN: UnitRow[] = UNITS.map((unit) => ({ ...unit, segregated: false }));

function seen(units: UnitRow[], links: LinkRow[], role: Role, home: string): string {
  const sight = computeSight(units, links, { userId: 'u', role, homeUnitId: home });
  return sight.unitIds.join(' ');
}

function share(unitAId: string, unitBId: string): LinkRow {
  return { unitAId, unitBId, effect: 'share' };
}

function block(unitAId: string, unitBId: string): LinkRow {
  return { unitAId, unitBId, effect: 'block' };
}

type Case = {
  name: string;
  units: UnitRow[];
  links: LinkRow[];
  role: Role;
  home: string;
  sees: string;
};

const RULES: Case[] = [
  {
    name: 'an open tree: everyone sees every unit',
    units: OPEN,
    links: [],
    role: 'banker',
    home: 'A1',
    sees: 'R A A1 A2 B X X1 X2',
  },
  {
    name: 'a wall hides the commons from the team behind it, and the team from the commons',
    units: UNITS,
    links: [],
    role: 'banker',
    home: 'B',
    sees: 'R A A1 B',
  },
  {
    name: 'a banker behind a wall sees only the compartment (and a nested wall is its own)',
    units: UNITS,
    links: [],
    role: 'banker',
    home: 'X2',
    sees: 'X X2',
  },
  {
    name: 'a nested wall splits the compartment again',
    units: UNITS,
    links: [],
    role: 'banker',
    home: 'X1',
    sees: 'X1',
  },
  {
    name: 'an analyst follows the same rule as a banker',
    units: UNITS,
    links: [],
    role: 'analyst',
    home: 'X2',
    sees: 'X X2',
  },
  {
    name: 'a manager sees down their own line, through walls',
    units: UNITS,
    links: [],
    role: 'manager',
    home: 'X',
    sees: 'X X1 X2',
  },
  {
    name: 'a manager at the root sees every unit',
    units: UNITS,
    links: [],
    role: 'manager',
    home: 'R',
    sees: 'R A A1 A2 B X X1 X2',
  },
  {
    name: 'a manager inside a wall still cannot see out of it',
    units: UNITS,
    links: [],
    role: 'manager',
    home: 'X2',
    sees: 'X X2',
  },
  {
    name: 'a share link reopens a wall between two teams, both ways',
    units: UNITS,
    links: [share('B', 'X')],
    role: 'banker',
    home: 'B',
    sees: 'R A A1 B X X2',
  },
  {
    name: 'a share link reaches the other end the same way round',
    units: UNITS,
    links: [share('B', 'X')],
    role: 'banker',
    home: 'X2',
    sees: 'B X X2',
  },
  {
    name: 'a share link does not reach through another wall',
    units: UNITS,
    links: [share('B', 'X')],
    role: 'banker',
    home: 'X1',
    sees: 'X1',
  },
  {
    name: 'a block link hides a pair of open teams from each other',
    units: OPEN,
    links: [block('A', 'B')],
    role: 'banker',
    home: 'A1',
    sees: 'R A A1 A2 X X1 X2',
  },
  {
    name: 'a block link is two-way',
    units: OPEN,
    links: [block('A', 'B')],
    role: 'banker',
    home: 'B',
    sees: 'R B X X1 X2',
  },
  {
    name: 'a block link beats a share link on a pair inside it',
    units: OPEN,
    links: [block('A', 'B'), share('A1', 'B')],
    role: 'banker',
    home: 'A1',
    sees: 'R A A1 A2 X X1 X2',
  },
  {
    name: 'a block link beats the manager line',
    units: OPEN,
    links: [block('A', 'A1')],
    role: 'manager',
    home: 'A',
    sees: 'R A A2 B X X1 X2',
  },
];

for (const rule of RULES) {
  test(rule.name, () => {
    assert.equal(seen(rule.units, rule.links, rule.role, rule.home), rule.sees);
  });
}

test('an open tree is `all`, a wall is not, and managers manage their own line', () => {
  const open = computeSight(OPEN, [], { userId: 'u', role: 'banker', homeUnitId: 'A' });
  assert.equal(open.all, true);
  assert.deepEqual(open.manages, []);
  const walled = computeSight(UNITS, [], { userId: 'u', role: 'banker', homeUnitId: 'A' });
  assert.equal(walled.all, false);
  const manager = computeSight(UNITS, [], { userId: 'u', role: 'manager', homeUnitId: 'A' });
  assert.deepEqual(manager.manages, ['A', 'A1', 'A2']);
});

test('an admin sees and manages everything; anonymous sees nothing', () => {
  const admin = computeSight(UNITS, [], { userId: 'u', role: 'admin', homeUnitId: 'X1' });
  assert.equal(admin.all, true);
  assert.equal(admin.manages, 'all');
  const anonymous = computeSight(UNITS, [], { userId: 'u', role: 'anonymous', homeUnitId: 'R' });
  assert.deepEqual([anonymous.all, anonymous.unitIds], [false, []]);
});

test('loadSight reads the tree, treats archived units like any other, and defaults to the root', () => {
  const { db, units, actors } = buildTeams();
  const north = loadSight(db, actors.northBanker);
  assert.deepEqual([...north.unitIds].sort(), [units.root, units.north, units.south].sort());
  assert.equal(north.homeUnitId, units.north);
  db.prepare("UPDATE units SET archived_at = '2026-12-09T00:00:00.000Z' WHERE id = ?").run(
    units.east,
  );
  assert.equal(loadSight(db, actors.northBanker).unitIds.length, 3);
  assert.deepEqual(loadSight(db, actors.eastBanker).unitIds, [units.east]);
  assert.equal(loadSight(db, BANKER).homeUnitId, ROOT_UNIT_ID);
});

test('system and import actors get the system sight, and a request-attached sight wins', () => {
  const { db, actors } = buildTeams();
  const mail = { id: 'system:mail', name: 'Mail', role: 'admin' } as const;
  const imported = { id: 'import:batch', name: 'Import', role: 'admin' } as const;
  assert.equal(sightOf(db, mail), SYSTEM_SIGHT);
  assert.equal(sightOf(db, imported), SYSTEM_SIGHT);
  assert.equal(sightOf(db, ADMIN).all, true);
  const attached = loadSight(db, actors.eastBanker);
  assert.equal(sightOf(db, { ...actors.northBanker, sight: attached }), attached);
});

test('a link added later takes effect on the next load', () => {
  const { db, units, actors } = buildTeams();
  assert.equal(loadSight(db, actors.northBanker).unitIds.includes(units.east), false);
  addLink(db, units.north, units.east, 'share');
  assert.equal(loadSight(db, actors.northBanker).unitIds.includes(units.east), true);
  const late = addMember(db, 'late', 'banker', addUnit(db, 'Late', units.root));
  assert.equal(loadSight(db, late).unitIds.includes(units.east), false);
});

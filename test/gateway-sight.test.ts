import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { z } from 'zod';
import { ambientSight } from '../src/auth/scope.ts';
import type { Sight } from '../src/auth/sight.ts';
import { defineCommand, execute } from '../src/commands/gateway.ts';
import type { CommandRegistry } from '../src/commands/gateway.ts';
import { findRow, requireRow, versionOf } from '../src/commands/shared.ts';
import { count, run, statusOf } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';

const UPDATE = { name: 'Renamed', product: 'term_loan' };

function nameOf(fixture: ReturnType<typeof buildTeams>, id: string): string {
  const row = fixture.db.prepare('SELECT name FROM deals WHERE id = ?').get(id) as {
    name: string;
  };
  return row.name;
}

test('a North banker updating an East deal gets 404, no audit row and no change', () => {
  const fixture = buildTeams();
  const { db, actors, deals } = fixture;
  const audits = count(db, 'audit_log');
  const receipts = count(db, 'receipts');
  const status = statusOf(() =>
    run(db, actors.northBanker, 'deal.update', { id: deals.east, ...UPDATE }, 1),
  );
  assert.equal(status, 404);
  assert.equal(count(db, 'audit_log'), audits);
  assert.equal(count(db, 'receipts'), receipts);
  assert.equal(nameOf(fixture, deals.east), 'East deal');
});

test('the same refusal as a missing deal, for every role outside the wall', () => {
  const { db, actors, deals } = buildTeams();
  const missing = statusOf(() =>
    run(db, actors.northManager, 'deal.update', { id: randomUUID(), ...UPDATE }, 1),
  );
  for (const actor of [actors.northBanker, actors.northManager, actors.southBanker]) {
    const hidden = statusOf(() => run(db, actor, 'deal.update', { id: deals.east, ...UPDATE }, 1));
    assert.deepEqual([hidden, missing], [404, 404]);
  }
});

test('teams that are open to each other, and the team itself, still work', () => {
  const fixture = buildTeams();
  const { db, actors, deals } = fixture;
  run(db, actors.northBanker, 'deal.update', { id: deals.north, ...UPDATE, name: 'N2' }, 1);
  run(db, actors.southBanker, 'deal.update', { id: deals.north, ...UPDATE, name: 'N3' }, 2);
  run(db, actors.eastBanker, 'deal.update', { id: deals.east, ...UPDATE, name: 'E2' }, 1);
  run(db, actors.eastManager, 'deal.update', { id: deals.east, ...UPDATE, name: 'E3' }, 2);
  assert.deepEqual([nameOf(fixture, deals.north), nameOf(fixture, deals.east)], ['N3', 'E3']);
});

test('an admin works on every team', () => {
  const { db, deals } = buildTeams();
  const admin = { id: 'test-admin', name: 'Admin', role: 'admin' } as const;
  run(db, admin, 'deal.update', { id: deals.east, ...UPDATE, name: 'By admin' }, 1);
});

test('the gateway loads sight from the database, never from the actor it was handed', () => {
  const { db, actors, deals } = buildTeams();
  const everything: Sight = {
    ...actors.northBanker.sight,
    userId: 'x',
    homeUnitId: 'x',
    all: true,
    unitIds: [],
    manages: 'all',
  };
  const boasting = { ...actors.northBanker, sight: everything };
  assert.equal(
    statusOf(() => run(db, boasting, 'deal.update', { id: deals.east, ...UPDATE }, 1)),
    404,
  );
});

test('the handler gets its sight, the ambient sight lasts one command, and findRow follows it', () => {
  const { db, actors, deals, units } = buildTeams();
  const seen: { sight?: Sight; east?: unknown; north?: unknown; version?: number } = {};
  const registry: CommandRegistry = {
    'test.peek': defineCommand({
      schema: z.strictObject({}),
      roles: ['banker'],
      handler: ({ db: handlerDb, sight }) => {
        seen.sight = sight;
        seen.east = findRow(handlerDb, 'deals', deals.east);
        seen.north = findRow(handlerDb, 'deals', deals.north);
        seen.version = versionOf('deals')(handlerDb, { id: deals.east });
        return { recordType: 'main', recordId: 'm', before: null, after: null, result: {} };
      },
    }),
  };
  execute(
    db,
    actors.northBanker,
    { command: 'test.peek', idempotencyKey: 'k', input: {} },
    registry,
  );
  assert.equal(seen.sight?.homeUnitId, units.north);
  assert.equal(seen.east, undefined);
  assert.equal(seen.version, undefined);
  assert.ok(seen.north);
  assert.equal(ambientSight(), undefined);
  assert.equal(findRow(db, 'deals', deals.east) !== undefined, true);
});

test('the ambient sight is cleared when a command fails', () => {
  const { db, actors } = buildTeams();
  const registry: CommandRegistry = {
    'test.boom': defineCommand({
      schema: z.strictObject({}),
      roles: ['banker'],
      handler: () => {
        throw new Error('boom');
      },
    }),
  };
  const request = { command: 'test.boom', idempotencyKey: 'k', input: {} };
  assert.throws(() => execute(db, actors.northBanker, request, registry), /boom/);
  assert.equal(ambientSight(), undefined);
});

function touchEast(handsOff: boolean, eastId: string, recordType = 'deal'): CommandRegistry {
  return {
    'test.touch': defineCommand({
      schema: z.strictObject({}),
      roles: ['banker'],
      handsOff,
      handler: ({ db }) => {
        const row = db.prepare('SELECT * FROM deals WHERE id = ?').get(eastId) as Record<
          string,
          unknown
        >;
        db.prepare("UPDATE deals SET name = 'sneaky' WHERE id = ?").run(eastId);
        return {
          recordType,
          recordId: eastId,
          before: row,
          after: { ...row, name: 'sneaky' },
          result: {},
        };
      },
    }),
  };
}

test('the backstop rolls back a handler that reached a hidden row without findRow', () => {
  const fixture = buildTeams();
  const { db, actors, deals } = fixture;
  const request = { command: 'test.touch', idempotencyKey: 'k', input: {} };
  const audits = count(db, 'audit_log');
  assert.equal(
    statusOf(() => execute(db, actors.northBanker, request, touchEast(false, deals.east))),
    404,
  );
  assert.equal(nameOf(fixture, deals.east), 'East deal');
  assert.equal(count(db, 'audit_log'), audits);
  assert.equal(
    statusOf(() => execute(db, actors.northBanker, request, touchEast(true, deals.east))),
    404,
  );
  assert.equal(nameOf(fixture, deals.east), 'East deal');
});

test('an unscoped record type is not checked, and a visible row passes', () => {
  const { db, actors, deals } = buildTeams();
  const request = { command: 'test.touch', idempotencyKey: 'k', input: {} };
  execute(db, actors.northBanker, request, touchEast(false, deals.north));
  execute(
    db,
    actors.northBanker,
    { ...request, idempotencyKey: 'k2' },
    touchEast(false, deals.east, 'company'),
  );
});

test('handsOff lets a command hand a visible row to a team the actor cannot see', () => {
  const fixture = buildTeams();
  const { db, actors, deals, units } = fixture;
  const handOff = (handsOff: boolean): CommandRegistry => ({
    'test.hand': defineCommand({
      schema: z.strictObject({}),
      roles: ['banker'],
      handsOff,
      handler: ({ db: handlerDb }) => {
        const before = requireRow<Record<string, unknown>>(handlerDb, 'deals', deals.north, 'Deal');
        handlerDb.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.east, deals.north);
        const after = { ...before, unit_id: units.east };
        return { recordType: 'deal', recordId: deals.north, before, after, result: {} };
      },
    }),
  });
  const request = { command: 'test.hand', idempotencyKey: 'k', input: {} };
  assert.equal(
    statusOf(() => execute(db, actors.northBanker, request, handOff(false))),
    404,
  );
  assert.equal(
    (db.prepare('SELECT unit_id FROM deals WHERE id = ?').get(deals.north) as { unit_id: string })
      .unit_id,
    units.north,
  );
  execute(db, actors.northBanker, request, handOff(true));
  assert.equal(
    (db.prepare('SELECT unit_id FROM deals WHERE id = ?').get(deals.north) as { unit_id: string })
      .unit_id,
    units.east,
  );
});

test('creating a deal owned by someone in a team the actor cannot see is refused and undone', () => {
  const { db, actors, companyId } = buildTeams();
  const before = count(db, 'deals');
  const pipeline = db.prepare("SELECT id FROM pipelines WHERE key = 'commercial'").get() as {
    id: string;
  };
  const input = {
    companyId,
    pipelineId: pipeline.id,
    product: 'term_loan',
    ownerId: actors.eastBanker.id,
  };
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'deal.create', input)),
    404,
  );
  assert.equal(count(db, 'deals'), before);
  run(db, actors.northBanker, 'deal.create', { ...input, ownerId: actors.southBanker.id });
  assert.equal(count(db, 'deals'), before + 1);
});

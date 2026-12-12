import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { commandRegistry, runCommand } from '../src/commands/index.ts';
import { AppError } from '../src/errors.ts';
import { count } from './helpers.ts';
import { SCOPED_COMMANDS, UNSCOPED_COMMANDS, extrasOf } from './sight-command-cases.ts';
import type { Extras } from './sight-command-cases.ts';
import { scopedRows } from './sight-routes.ts';
import { buildWorld } from './sight-world.ts';
import type { World } from './sight-world.ts';

/** The same input with every id of East's work swapped for one that exists nowhere. */
function asMissing(world: World, input: unknown): unknown {
  let text = JSON.stringify(input);
  for (const id of Object.values(world.work.east)) {
    text = text.replaceAll(id, randomUUID());
  }
  return JSON.parse(text);
}

function attempt(
  world: World,
  extras: Extras,
  actor: Actor,
  name: string,
  missing = false,
): number {
  const attack = SCOPED_COMMANDS[name]!(world, extras);
  const input = missing ? asMissing(world, attack.input) : attack.input;
  try {
    runCommand(world.db, actor, {
      command: name,
      idempotencyKey: randomUUID(),
      expectedVersion: attack.version,
      input,
    });
  } catch (error) {
    if (error instanceof AppError) {
      return error.status;
    }
    throw error;
  }
  return 0;
}

test('every registered command is aimed at hidden work or documented as unscoped', () => {
  const registered = Object.keys(commandRegistry).sort();
  const scoped = Object.keys(SCOPED_COMMANDS);
  const unscoped = Object.keys(UNSCOPED_COMMANDS);
  assert.deepEqual(
    registered.filter((name) => !scoped.includes(name) && !unscoped.includes(name)),
    [],
    'classify the new command in test/sight-command-cases.ts (scoped) or test/sight-command-unscoped.ts',
  );
  assert.deepEqual(
    [...scoped, ...unscoped].filter((name) => !registered.includes(name)),
    [],
    'a classified command no longer exists',
  );
  assert.deepEqual(
    scoped.filter((name) => unscoped.includes(name)),
    [],
  );
  for (const [name, reason] of Object.entries(UNSCOPED_COMMANDS)) {
    assert.ok(reason.length > 3, name);
  }
});

const OUTSIDERS = (world: World): Actor[] => [
  world.actors.northBanker,
  world.actors.northManager,
  world.actors.northAnalyst,
  world.actors.southBanker,
];

for (const name of Object.keys(SCOPED_COMMANDS)) {
  test(`${name} against East's record is a 404 that writes nothing`, () => {
    const world = buildWorld();
    const extras = extrasOf(world);
    const roles = commandRegistry[name]!.roles as readonly string[];
    const actors = OUTSIDERS(world).filter((actor) => roles.includes(actor.role));
    assert.ok(actors.length > 0, 'no outsider may run it');
    const eastActor = roles.includes('banker') ? world.actors.eastBanker : world.actors.eastManager;
    for (const actor of actors) {
      const rows = scopedRows(world.db);
      const audits = count(world.db, 'audit_log');
      const expected = SCOPED_COMMANDS[name]!(world, extras).status ?? 404;
      const hidden = attempt(world, extras, actor, name);
      assert.equal(hidden, expected, `${name} as ${actor.id}`);
      assert.equal(
        attempt(world, extras, actor, name, true),
        hidden,
        'a missing id answers differently',
      );
      assert.equal(count(world.db, 'audit_log'), audits, 'an audit row was written');
      assert.deepEqual(scopedRows(world.db), rows, 'a row changed');
    }
    // Control: the input is good enough for East's own people to get past the 404.
    if (!SCOPED_COMMANDS[name]!(world, extras).noControl) {
      assert.notEqual(attempt(world, extras, eastActor, name), 404, `${name} as ${eastActor.id}`);
    }
  });
}

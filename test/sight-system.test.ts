import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { ROOT_UNIT_ID } from '../src/auth/sight.ts';
import { runImport } from '../src/import/run.ts';
import { basePayload, dealByCase, postIntake, startApp } from './concept-harness.ts';
import { ADMIN, count, run, statusOf } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';

const FIXTURES = new URL('./fixtures/import/', import.meta.url).pathname;
const reportDir = mkdtempSync(join(tmpdir(), 'crm-sight-system-'));

function unitOf(db: DatabaseSync, table: string, id: string): string {
  const row = db.prepare(`SELECT unit_id FROM ${table} WHERE id = ?`).get(id) as {
    unit_id: string;
  };
  return row.unit_id;
}

function importKind(db: DatabaseSync, kind: 'companies' | 'contacts' | 'deals'): void {
  runImport(db, {
    system: 'hubspot',
    kind,
    file: `${FIXTURES}hubspot-${kind}.csv`,
    commit: true,
    actor: ADMIN.id,
    reportDir,
  });
}

test('a concept deal lands in the root, and its note and task follow when it moves', async () => {
  const { db, units } = buildTeams();
  const app = await startApp(db);
  try {
    await postIntake(app, basePayload({ outcome: { status: 'dead', reason: 'no_response' } }));
    const deal = dealByCase(db) as { id: string };
    assert.equal(unitOf(db, 'deals', deal.id), ROOT_UNIT_ID);
    const note = db.prepare('SELECT id FROM activities WHERE concept_deal_id = ?').get(deal.id) as {
      id: string;
    };
    assert.equal(unitOf(db, 'activities', note.id), ROOT_UNIT_ID);
    db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.north, deal.id);
    assert.equal(unitOf(db, 'activities', note.id), units.north);
    const tasks = db.prepare('SELECT unit_id FROM tasks WHERE deal_id = ?').all(deal.id) as {
      unit_id: string;
    }[];
    assert.ok(tasks.every((task) => task.unit_id === units.north));
  } finally {
    app.close();
  }
});

test('a later concept post still updates a deal that now sits in a walled team', async () => {
  const { db, units } = buildTeams();
  const app = await startApp(db);
  try {
    await postIntake(app, basePayload());
    const deal = dealByCase(db) as { id: string };
    db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.east, deal.id);
    const again = await postIntake(
      app,
      basePayload({ updatedAt: '2026-12-02T10:00:00.000Z', stage: 'qualified' }),
    );
    assert.equal(again.status, 200);
    const rows = db.prepare('SELECT id FROM deals WHERE concept_case_id = ?').all('case-1');
    assert.equal(rows.length, 1);
    assert.equal(unitOf(db, 'deals', deal.id), units.east);
  } finally {
    app.close();
  }
});

test('an imported deal takes its owner unit', () => {
  const { db, units, actors } = buildTeams();
  db.prepare("UPDATE users SET email = 'someone-else@example.test' WHERE id = 'test-banker'").run();
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(
    'test-banker@example.test',
    actors.eastBanker.id,
  );
  importKind(db, 'companies');
  importKind(db, 'contacts');
  importKind(db, 'deals');
  const owned = db
    .prepare("SELECT id, owner_id FROM deals WHERE name = 'Acme equipment line'")
    .get() as { id: string; owner_id: string };
  assert.equal(owned.owner_id, actors.eastBanker.id);
  assert.equal(unitOf(db, 'deals', owned.id), units.east);
  const unowned = db.prepare("SELECT id FROM deals WHERE name = 'Birch term loan'").get() as {
    id: string;
  };
  assert.equal(unitOf(db, 'deals', unowned.id), ROOT_UNIT_ID);
});

test('custom values of a hidden deal are refused and a visible one is written', () => {
  const { db, actors, deals } = buildTeams();
  const field = run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label: 'Collateral',
    kind: 'text',
  }).id;
  const setMany = (actor: Actor, recordId: string) =>
    run(db, actor, 'customValue.setMany', {
      object: 'deal',
      recordId,
      values: [{ fieldId: field, value: 'Equipment' }],
    });
  const setOne = (actor: Actor, recordId: string) =>
    run(db, actor, 'customValue.set', { fieldId: field, recordId, value: 'Equipment' });
  assert.equal(
    statusOf(() => setMany(actors.northBanker, deals.east)),
    404,
  );
  assert.equal(
    statusOf(() => setOne(actors.northBanker, deals.east)),
    404,
  );
  assert.equal(count(db, 'custom_values'), 0);
  assert.equal(
    statusOf(() => setMany(actors.eastBanker, deals.east)),
    0,
  );
  assert.equal(
    statusOf(() => setOne(actors.northBanker, deals.south)),
    0,
  );
  assert.equal(count(db, 'custom_values'), 2);
  assert.equal(
    statusOf(() => setOne(actors.northBanker, deals.east)),
    404,
  );
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { ADMIN, BANKER, MANAGER, run, statusOf } from './helpers.ts';
import { databaseWithBankers, importFile, tempCsv } from './import-fixtures.ts';
import { startClient } from './sight-client.ts';

const COMMERCIAL = '21081ae9-7cc9-4906-aa9f-d57b005aae6e';
const SBA = 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4';
const DEPOSITS = '9181af3e-bb87-4362-b36b-45fa10db2b07';

function database(): DatabaseSync {
  const db = databaseWithBankers();
  importFile(db, tempCsv('Record ID,Company name\n9001,Harborview\n'), 'companies', true);
  return db;
}

function stageIdOf(db: DatabaseSync, pipelineId: string, name: string): string {
  const row = db
    .prepare('SELECT id FROM pipeline_stages WHERE pipeline_id = ? AND name = ?')
    .get(pipelineId, name) as { id: string };
  return row.id;
}

/** Deals of company 9001 from [id, name, pipeline, stage, lost reason] rows. */
function dealFile(rows: string[][]): string {
  const header =
    'Record ID,Deal name,Pipeline,Deal stage,Amount,Closed lost reason,Associated Company IDs';
  const lines = rows.map(([id, name, pipeline, stage, reason = '']) =>
    [id, name, pipeline, stage, '1000', reason, '9001'].join(','),
  );
  return tempCsv([header, ...lines].join('\n'));
}

function stagesOf(db: DatabaseSync): Record<string, string> {
  const rows = db
    .prepare(
      `SELECT d.name AS deal, s.name AS stage FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id`,
    )
    .all() as { deal: string; stage: string }[];
  return Object.fromEntries(rows.map((row) => [row.deal, row.stage]));
}

test('HubSpot out-of-the-box stages are mapped to the nearest commercial stages', () => {
  const db = database();
  const file = dealFile([
    ['1', 'Appt', 'Sales Pipeline', 'Appointment Scheduled'],
    ['2', 'Qualified', 'Sales Pipeline', 'Qualified To Buy'],
    ['3', 'Presentation', 'Sales Pipeline', 'Presentation Scheduled'],
    ['4', 'Bought in', 'Sales Pipeline', 'Decision Maker Bought-In'],
    ['5', 'Contract', 'Sales Pipeline', 'Contract Sent'],
    ['6', 'Won', 'Sales Pipeline', 'Closed Won'],
    ['7', 'Lost', 'Sales Pipeline', 'Closed Lost', 'Withdrew'],
  ]);
  const result = importFile(db, file, 'deals', true);
  assert.deepEqual(result.summary.errors, []);
  assert.deepEqual(stagesOf(db), {
    Appt: 'Discovery',
    Qualified: 'Application',
    Presentation: 'Underwriting',
    'Bought in': 'Approved',
    Contract: 'Closing',
    Won: 'Booked',
    Lost: 'Lost',
  });
});

test('an unmapped stage is a row error that names the mapping page', () => {
  const db = database();
  const file = dealFile([['1', 'Stuck', 'Commercial lending', 'Negotiating']]);
  const note = importFile(db, file, 'deals').summary.errors[0];
  assert.match(
    note?.message ?? '',
    /Stage "Negotiating" in pipeline "Commercial lending" has no mapping/,
  );
  assert.match(note?.message ?? '', /Mappings on the Imports page \(\/admin\/imports\)/);
  assert.equal(note?.key, '1');
  assert.equal(note?.name, 'Stuck');
});

test('an unmapped pipeline is a row error that names the mapping page', () => {
  const db = database();
  const file = dealFile([['1', 'Odd', 'Treasury Mgmt', 'Discovery']]);
  const message = importFile(db, file, 'deals').summary.errors[0]?.message ?? '';
  assert.match(message, /Pipeline "Treasury Mgmt" has no mapping/);
  assert.match(message, /\/admin\/imports/);
});

test('a pipeline mapping and a stage mapping per pipeline place the deal', () => {
  const db = database();
  run(db, ADMIN, 'importMapping.set', {
    kind: 'pipeline',
    sourceValue: 'Treasury Mgmt',
    target: DEPOSITS,
  });
  run(db, ADMIN, 'importMapping.set', {
    kind: 'pipeline',
    sourceValue: 'Small business',
    target: SBA,
  });
  run(db, ADMIN, 'importMapping.set', {
    kind: 'stage',
    sourceValue: ' Negotiating ',
    target: stageIdOf(db, SBA, 'Credit approval'),
  });
  run(db, ADMIN, 'importMapping.set', {
    kind: 'stage',
    sourceValue: 'negotiating',
    target: stageIdOf(db, COMMERCIAL, 'Closing'),
  });
  const file = dealFile([
    ['1', 'ACH', 'Treasury Mgmt', 'Discovery'],
    ['2', 'SBA deal', 'Small business', 'Negotiating'],
    ['3', 'Commercial deal', 'Commercial lending', 'Negotiating'],
  ]);
  const result = importFile(db, file, 'deals', true);
  assert.deepEqual(result.summary.errors, []);
  assert.deepEqual(stagesOf(db), {
    ACH: 'Discovery',
    'SBA deal': 'Credit approval',
    'Commercial deal': 'Closing',
  });
  const pipelines = db.prepare('SELECT name, pipeline_id FROM deals ORDER BY name').all() as {
    name: string;
    pipeline_id: string;
  }[];
  assert.deepEqual(
    pipelines.map((row) => row.pipeline_id),
    [DEPOSITS, COMMERCIAL, SBA],
  );
});

test('an admin can change a shipped default and a mapping to an archived stage is refused', () => {
  const db = database();
  run(db, ADMIN, 'importMapping.set', {
    kind: 'stage',
    sourceValue: 'Contract Sent',
    target: stageIdOf(db, COMMERCIAL, 'Approved'),
  });
  const file = dealFile([['1', 'Contract', 'Sales Pipeline', 'Contract Sent']]);
  importFile(db, file, 'deals', true);
  assert.deepEqual(stagesOf(db), { Contract: 'Approved' });
  const bad = { kind: 'stage', sourceValue: 'x', target: 'not-a-stage' };
  assert.equal(
    statusOf(() => run(db, ADMIN, 'importMapping.set', bad)),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'importMapping.set', { ...bad, kind: 'pipeline' })),
    400,
  );
  for (const actor of [MANAGER, BANKER]) {
    assert.equal(
      statusOf(() => run(db, actor, 'importMapping.set', bad)),
      403,
    );
  }
});

test('the Imports page lists the pipeline and stage mappings and saves a new one', async () => {
  const db = database();
  const client = await startClient(db);
  try {
    const before = await client.get(ADMIN, '/admin/imports');
    assert.match(before.text, /Pipelines mappings/);
    assert.match(before.text, /Stages mappings/);
    assert.match(before.text, /HubSpot pipeline/);
    assert.match(before.text, /sales pipeline/);
    assert.match(before.text, /appointment scheduled \(in Commercial lending\)/);
    assert.match(before.text, /Commercial lending: Discovery/);
    const saved = await client.post(ADMIN, '/admin/imports/mappings/stage', {
      sourceValue: 'Negotiating',
      target: stageIdOf(db, COMMERCIAL, 'Closing'),
    });
    assert.equal(saved.status, 303);
    const after = await client.get(ADMIN, '/admin/imports');
    assert.match(after.text, /negotiating \(in Commercial lending\)/);
  } finally {
    client.close();
  }
});

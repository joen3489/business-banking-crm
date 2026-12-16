import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addCompany, pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

function keysOf(db: ReturnType<typeof freshDatabase>, pipeline: string): string[] {
  const rows = db
    .prepare(
      'SELECT key FROM pipeline_stages WHERE pipeline_id = ? AND archived = 0 ORDER BY position',
    )
    .all(pipeline) as { key: string }[];
  return rows.map((row) => row.key);
}

test('stage commands are for managers and admins; a banker or analyst is refused', () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  const stage = stageId(db, pipeline, 'application');
  const added = run(db, MANAGER, 'pipeline.addStage', {
    pipelineId: pipeline,
    name: 'Committee',
    defaultProbabilityBasisPoints: 6000,
  });
  run(db, MANAGER, 'pipeline.updateStage', { id: added.id, name: 'Credit committee' }, 1);
  for (const actor of [BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'pipeline.addStage', { pipelineId: pipeline, name: 'X' })),
      403,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'pipeline.updateStage', { id: stage, name: 'X' }, 1)),
      403,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'pipeline.moveStage', { id: stage, direction: 'up' }, 1)),
      403,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'pipeline.archiveStage', { id: stage }, 1)),
      403,
    );
  }
});

test('addStage places a stage after another or before the won stage, with a key from its name', () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  const added = run(db, ADMIN, 'pipeline.addStage', {
    pipelineId: pipeline,
    name: 'Credit Committee',
    afterStageId: stageId(db, pipeline, 'underwriting'),
    defaultProbabilityBasisPoints: 7000,
  });
  const atEnd = run(db, ADMIN, 'pipeline.addStage', {
    pipelineId: pipeline,
    name: 'Funding',
    defaultProbabilityBasisPoints: 9500,
  });
  assert.deepEqual(keysOf(db, pipeline), [
    'lead',
    'discovery',
    'application',
    'underwriting',
    'credit_committee',
    'approved',
    'closing',
    'funding',
    'booked',
    'lost',
  ]);
  const row = db.prepare('SELECT * FROM pipeline_stages WHERE id = ?').get(added.id);
  assert.equal(row?.kind, 'open');
  assert.equal(row?.default_probability_bps, 7000);
  assert.equal(row?.built_in, 0);
  assert.ok(atEnd.id);
});

test('addStage refuses a duplicate name, a won stage as the anchor and a missing pipeline', () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'pipeline.addStage', { pipelineId: pipeline, name: 'Lead' })),
    409,
  );
  assert.equal(
    statusOf(() =>
      run(db, ADMIN, 'pipeline.addStage', {
        pipelineId: pipeline,
        name: 'After won',
        afterStageId: stageId(db, pipeline, 'booked'),
      }),
    ),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'pipeline.addStage', { pipelineId: 'nope', name: 'Z' })),
    404,
  );
});

test('updateStage renames and changes probability, versioned; won and lost keep theirs', () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  const stage = stageId(db, pipeline, 'application');
  const updated = run(
    db,
    ADMIN,
    'pipeline.updateStage',
    { id: stage, name: 'Loan application', defaultProbabilityBasisPoints: 4500 },
    1,
  );
  assert.equal(updated.version, 2);
  assert.equal(
    db.prepare('SELECT key, name FROM pipeline_stages WHERE id = ?').get(stage)?.key,
    'application',
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'pipeline.updateStage', { id: stage, name: 'Again' }, 1)),
    409,
  );
  const won = stageId(db, pipeline, 'booked');
  assert.equal(
    statusOf(() =>
      run(
        db,
        ADMIN,
        'pipeline.updateStage',
        { id: won, name: 'Booked', defaultProbabilityBasisPoints: 50 },
        1,
      ),
    ),
    409,
  );
  run(db, ADMIN, 'pipeline.updateStage', { id: won, name: 'Funded' }, 1);
});

test('moveStage swaps neighbours, keeps the first stage first and won and lost last', () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  const discovery = stageId(db, pipeline, 'discovery');
  // Equal chances, so the swap keeps probabilities from falling as stages advance.
  db.prepare('UPDATE pipeline_stages SET default_probability_bps = 4000 WHERE id = ?').run(
    discovery,
  );
  run(db, ADMIN, 'pipeline.moveStage', { id: discovery, direction: 'down' }, 1);
  assert.deepEqual(keysOf(db, pipeline).slice(0, 3), ['lead', 'application', 'discovery']);
  const lead = stageId(db, pipeline, 'lead');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'pipeline.moveStage', { id: lead, direction: 'down' }, 1)),
    409,
  );
  const application = stageId(db, pipeline, 'application');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'pipeline.moveStage', { id: application, direction: 'up' }, 2)),
    409,
  );
  const closing = stageId(db, pipeline, 'closing');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'pipeline.moveStage', { id: closing, direction: 'down' }, 1)),
    409,
  );
  const booked = stageId(db, pipeline, 'booked');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'pipeline.moveStage', { id: booked, direction: 'up' }, 1)),
    409,
  );
});

test('archiveStage is refused for built-in stages and for stages with open deals', () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  const deal = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: pipeline,
    product: 'term_loan',
  });
  const lead = stageId(db, pipeline, 'lead');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'pipeline.archiveStage', { id: lead }, 1)),
    409,
  );
  const discovery = stageId(db, pipeline, 'discovery');
  run(db, BANKER, 'deal.move', { id: deal.id, stageId: discovery }, 1);
  assert.throws(
    () => run(db, ADMIN, 'pipeline.archiveStage', { id: discovery }, 1),
    /1 open deal\(s\)/,
  );
  run(db, BANKER, 'deal.move', { id: deal.id, stageId: stageId(db, pipeline, 'application') }, 2);
  run(db, ADMIN, 'pipeline.archiveStage', { id: discovery }, 1);
  assert.equal(keysOf(db, pipeline).includes('discovery'), false);
});

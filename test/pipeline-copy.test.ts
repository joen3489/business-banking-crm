import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import { close, get, post, signIn, start } from './files-harness.ts';

type Copied = { id: string; stages: number; rules: number; tasks: number; productOnly: number };

function stagesOf(db: DatabaseSync, pipeline: string) {
  return db
    .prepare(
      `SELECT key, name, kind, default_probability_bps AS chance, stuck_after_days AS stuck,
              guidance, concept_key FROM pipeline_stages
       WHERE pipeline_id = ? AND archived = 0 ORDER BY position`,
    )
    .all(pipeline) as Record<string, unknown>[];
}

/** SBA lending with a rule for every deal, one for 7(a) only, two stage tasks and hidden fields. */
function dressSba(db: DatabaseSync) {
  const sba = pipelineId(db, 'sba');
  const application = stageId(db, sba, 'application');
  run(db, MANAGER, 'pipeline.setStageRule', { stageId: application, field: 'expected_close' });
  run(db, MANAGER, 'pipeline.setStageRule', {
    stageId: application,
    field: 'rate',
    products: ['sba_7a'],
  });
  run(db, MANAGER, 'stageTask.create', {
    stageId: application,
    title: 'Send the needs list',
    taskType: 'email',
    dueBusinessDays: 0,
    assignee: 'deal_owner',
  });
  run(db, MANAGER, 'stageTask.create', {
    stageId: application,
    title: 'Collect three years of tax returns',
    taskType: 'document_request',
    dueBusinessDays: 3,
    assignee: 'deal_owner',
    products: ['sba_7a'],
  });
  const version = (
    db.prepare('SELECT version FROM pipelines WHERE id = ?').get(sba) as { version: number }
  ).version;
  run(db, MANAGER, 'pipeline.hideFields', { id: sba, hidden: ['referral_source'] }, version);
  run(
    db,
    MANAGER,
    'pipeline.updateStage',
    { id: application, name: 'Application', stuckAfterDays: 9, guidance: 'Get the forms signed.' },
    1,
  );
  return { sba, application };
}

test('a copy carries stages, rules, stage tasks and hidden fields; product-only ones stay', () => {
  const db = freshDatabase();
  const { sba } = dressSba(db);
  const copied = run(db, MANAGER, 'pipeline.copy', {
    id: sba,
    name: 'SBA express',
  }) as unknown as Copied;
  assert.deepEqual(
    stagesOf(db, copied.id).map((stage) => ({ ...stage, concept_key: null })),
    stagesOf(db, sba).map((stage) => ({ ...stage, concept_key: null })),
  );
  assert.ok(stagesOf(db, copied.id).every((stage) => stage.concept_key === null));
  const pipeline = db
    .prepare('SELECT key, kind, hidden_fields FROM pipelines WHERE id = ?')
    .get(copied.id) as { key: string; kind: string; hidden_fields: string };
  assert.deepEqual(
    { ...pipeline },
    {
      key: 'sba_express',
      kind: 'product',
      hidden_fields: 'referral_source',
    },
  );
  const application = stageId(db, copied.id, 'application');
  const rules = db
    .prepare('SELECT field, products FROM stage_requirements WHERE stage_id = ?')
    .all(application) as { field: string; products: string | null }[];
  assert.deepEqual(
    rules.map((rule) => ({ ...rule })),
    [{ field: 'expected_close', products: null }],
  );
  const tasks = db
    .prepare('SELECT title, assignee FROM stage_task_templates WHERE stage_id = ?')
    .all(application) as { title: string }[];
  assert.deepEqual(
    tasks.map((task) => task.title),
    ['Send the needs list'],
  );
  assert.equal(copied.productOnly, 2);
  assert.equal(copied.rules, 1);
  assert.equal(copied.tasks, 1);
  const audit = db
    .prepare(
      "SELECT actor_role, record_id, after_json FROM audit_log WHERE command = 'pipeline.copy'",
    )
    .get() as { actor_role: string; record_id: string; after_json: string };
  assert.equal(audit.actor_role, 'manager');
  assert.equal(audit.record_id, copied.id);
  assert.equal(JSON.parse(audit.after_json).copied_from, sba);
  const products = db
    .prepare('SELECT count(*) AS n FROM products WHERE pipeline_id = ?')
    .get(copied.id) as { n: number };
  assert.equal(products.n, 0, 'products stay with the original');
});

test('only managers and admins copy, and a copy needs a name of its own', () => {
  const db = freshDatabase();
  const commercial = pipelineId(db);
  for (const actor of [BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'pipeline.copy', { id: commercial, name: 'Mine' })),
      403,
    );
  }
  assert.equal(
    statusOf(() => run(db, MANAGER, 'pipeline.copy', { id: commercial, name: 'Commercial' })),
    409,
  );
  const copied = run(db, ADMIN, 'pipeline.copy', { id: commercial, name: 'Commercial west' });
  assert.ok(stagesOf(db, copied.id).length > 3);
});

test('Settings, Pipelines offers Copy pipeline and says what was copied', async () => {
  const harness = await start();
  const marcus = await signIn(harness, 'marcus');
  const sba = pipelineId(harness.db, 'sba');
  const page = await (await get(harness, marcus, '/admin/pipelines')).text();
  assert.match(page, /<summary[^>]*>Copy pipeline<\/summary>/);
  assert.ok(page.includes(`/admin/pipelines/${sba}/copy`));
  const answer = await post(harness, marcus, `/admin/pipelines/${sba}/copy`, {
    name: 'SBA west',
  });
  assert.equal(answer.status, 303);
  const back = await (await get(harness, marcus, answer.headers.get('location') ?? '')).text();
  assert.match(back, /Pipeline copied: \d+ stages/);
  assert.match(back, /<h2>SBA west<\/h2>/);
  const priya = await signIn(harness, 'priya');
  const refused = await post(harness, priya, `/admin/pipelines/${sba}/copy`, { name: 'No' });
  assert.equal(refused.status, 403);
  await close(harness);
});

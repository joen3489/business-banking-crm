import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError } from '../src/errors.ts';
import { pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import { addDealFor, buildTeams, crawl } from './sight-harness.ts';

function keysOf(db: ReturnType<typeof freshDatabase>, pipeline: string): string[] {
  const rows = db
    .prepare(
      'SELECT key FROM pipeline_stages WHERE pipeline_id = ? AND archived = 0 ORDER BY position',
    )
    .all(pipeline) as { key: string }[];
  return rows.map((row) => row.key);
}

function refusedWith(action: () => unknown, sentence: RegExp): void {
  assert.throws(action, (error: unknown) => {
    return error instanceof AppError && error.status === 400 && sentence.test(error.message);
  });
}

test('a new stage lands by its probability, before won and lost', () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  run(db, ADMIN, 'pipeline.addStage', {
    pipelineId: pipeline,
    name: 'Committee',
    defaultProbabilityBasisPoints: 7000,
  });
  const keys = keysOf(db, pipeline);
  assert.deepEqual(keys.slice(3, 6), ['underwriting', 'committee', 'approved']);
  assert.deepEqual(keys.slice(-2), ['booked', 'lost']);
});

test('probabilities that fall as stages advance are refused with a sentence naming the stages', () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  refusedWith(
    () =>
      run(db, ADMIN, 'pipeline.addStage', {
        pipelineId: pipeline,
        name: 'Committee',
        afterStageId: stageId(db, pipeline, 'closing'),
        defaultProbabilityBasisPoints: 7000,
      }),
    /Committee \(70%\) would come after Closing \(90%\)/,
  );
  assert.ok(!keysOf(db, pipeline).includes('committee'), 'nothing was saved');
  const approved = stageId(db, pipeline, 'approved');
  refusedWith(
    () =>
      run(
        db,
        ADMIN,
        'pipeline.updateStage',
        { id: approved, name: 'Approved', defaultProbabilityBasisPoints: 5000 },
        1,
      ),
    /Approved \(50%\) would come after Underwriting \(60%\)/,
  );
  refusedWith(
    () =>
      run(
        db,
        ADMIN,
        'pipeline.moveStage',
        { id: stageId(db, pipeline, 'discovery'), direction: 'down' },
        1,
      ),
    /Discovery \(20%\) would come after Application \(40%\)/,
  );
});

test('managers change pipelines and products as admins do; a banker is refused', async () => {
  const { db } = buildTeams();
  const pipeline = pipelineId(db);
  const stage = stageId(db, pipeline, 'application');
  run(db, MANAGER, 'pipeline.updateStage', { id: stage, name: 'Application' }, 1);
  run(db, MANAGER, 'pipeline.create', { name: 'Leasing' });
  assert.equal(
    statusOf(() => run(db, BANKER, 'pipeline.create', { name: 'Fleet' })),
    403,
  );
  const pages = await crawl(db, MANAGER, ['/admin/pipelines', '/admin/products']);
  for (const path of ['/admin/pipelines', '/admin/products']) {
    assert.equal(pages[path]?.status, 200, path);
    assert.doesNotMatch(pages[path]!.text, /An admin makes changes/, path);
  }
  assert.match(pages['/admin/pipelines']!.text, /Add a stage/);
  assert.match(pages['/admin/pipelines']!.text, /Required to enter/);
  assert.match(pages['/admin/products']!.text, /Add a product/);
  assert.doesNotMatch(pages['/admin/products']!.text, /Edit the families/);
});

test('before an admin archives, the confirmation counts the open deals it affects', async () => {
  const fixture = buildTeams();
  const { db, companyId, actors, deals } = fixture;
  db.prepare("UPDATE deals SET product = 'equipment' WHERE id IN (?, ?)").run(
    deals.north,
    deals.east,
  );
  const pages = await crawl(db, ADMIN, ['/admin/pipelines', '/admin/products']);
  const stages = pages['/admin/pipelines']!.text;
  // buildTeams opens three term-loan deals at Lead (built in, never archived) in Commercial lending.
  assert.match(stages, /3 open deals use this pipeline\. Move them first\./);
  assert.match(stages, /No open deals use this stage\.\s+It leaves the board/);
  assert.match(pages['/admin/products']!.text, /2 open deals use this product\.\s+Deals keep it/);
  const pipeline = pipelineId(db);
  const discovery = stageId(db, pipeline, 'discovery');
  const extra = addDealFor(db, companyId, actors.northBanker, 'Moved deal');
  db.prepare('UPDATE deals SET stage_id = ? WHERE id = ?').run(discovery, extra);
  const after = (await crawl(db, ADMIN, ['/admin/pipelines']))['/admin/pipelines']!.text;
  assert.match(after, /1 open deal uses this stage\. Move them first\./);
});

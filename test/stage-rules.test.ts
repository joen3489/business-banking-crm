import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../src/errors.ts';
import { missingForStage } from '../src/domain/stage-rules.ts';
import type { RuleDeal } from '../src/domain/stage-rules.ts';
import { classifyDeal, stuckTip } from '../src/http/pages/today-deals.ts';
import type { AttentionDeal } from '../src/http/pages/today-deals.ts';
import { pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

const OLD = '2020-01-01T00:00:00.000Z';

function messageOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof AppError ? error.message : String(error);
  }
  return '';
}

/** Underwriting requires Expected close and a custom "Appraised value"; returns the field id. */
function requireOnUnderwriting(db: DatabaseSync): { fieldId: string; underwriting: string } {
  const field = run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label: 'Appraised value',
    kind: 'text',
  });
  const underwriting = stageId(db, pipelineId(db), 'underwriting');
  run(db, MANAGER, 'pipeline.setStageRule', { stageId: underwriting, field: 'expected_close' });
  run(db, ADMIN, 'pipeline.setStageRule', { stageId: underwriting, field: `custom:${field.id}` });
  return { fieldId: field.id, underwriting };
}

test('missingForStage names the empty fields that apply to the deal product', () => {
  const deal = {
    product: 'term_loan',
    amount_cents: 100,
    expected_close_on: null,
    naics_code: ' ',
    held: new Set(['f1']),
  } as unknown as RuleDeal;
  const rules = [
    { field: 'amount', products: null, label: 'Amount' },
    { field: 'expected_close', products: null, label: 'Expected close' },
    { field: 'company_naics', products: 'term_loan,sba_7a', label: 'Company NAICS code' },
    { field: 'rate', products: 'sba_7a', label: 'Rate' },
    { field: 'custom:f1', products: null, label: 'Held' },
    { field: 'custom:f2', products: null, label: 'Appraised value' },
  ];
  assert.deepEqual(missingForStage(deal, rules), [
    'Expected close',
    'Company NAICS code',
    'Appraised value',
  ]);
});

test('managers and admins set and remove stage rules, versioned and audited; bankers cannot', () => {
  const { db } = buildTeams();
  const pipeline = pipelineId(db);
  const underwriting = stageId(db, pipeline, 'underwriting');
  const input = { stageId: underwriting, field: 'amount' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'pipeline.setStageRule', input)),
    403,
  );
  const rule = run(db, MANAGER, 'pipeline.setStageRule', input);
  const limited = run(
    db,
    ADMIN,
    'pipeline.setStageRule',
    { ...input, products: ['sba_7a'] },
    rule.version,
  );
  assert.equal(limited.version, 2);
  for (const [field, status] of [
    ['nonsense', 400],
    ['custom:missing', 400],
  ] as const) {
    assert.equal(
      statusOf(() => run(db, MANAGER, 'pipeline.setStageRule', { stageId: underwriting, field })),
      status,
    );
  }
  const lead = stageId(db, pipeline, 'lead');
  assert.equal(
    statusOf(() => run(db, MANAGER, 'pipeline.setStageRule', { stageId: lead, field: 'amount' })),
    400,
  );
  run(db, MANAGER, 'pipeline.removeStageRule', { id: rule.id }, limited.version);
  const audited = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command LIKE 'pipeline.%StageRule'")
    .get() as { n: number };
  assert.equal(audited.n, 3);
});

test('updateStage takes days before stuck (1 to 365) and guidance', () => {
  const { db } = buildTeams();
  const underwriting = stageId(db, pipelineId(db), 'underwriting');
  const stage = run(
    db,
    MANAGER,
    'pipeline.updateStage',
    {
      id: underwriting,
      name: 'Underwriting',
      stuckAfterDays: 10,
      guidance: 'Order the appraisal.',
    },
    1,
  );
  assert.equal(stage.version, 2);
  assert.equal(
    statusOf(() =>
      run(
        db,
        MANAGER,
        'pipeline.updateStage',
        { id: underwriting, name: 'U', stuckAfterDays: 0 },
        2,
      ),
    ),
    400,
  );
});

test('a forward move or a win is refused naming what is missing; back, lose, reopen and imports are not', () => {
  const { db, deals, actors } = buildTeams();
  const { fieldId, underwriting } = requireOnUnderwriting(db);
  const pipeline = pipelineId(db);
  const deal = deals.north;
  const banker = actors.northBanker;
  // Lead to Underwriting passes Discovery and Application, which require nothing.
  assert.equal(
    messageOf(() => run(db, banker, 'deal.move', { id: deal, stageId: underwriting }, 1)),
    'Before Underwriting, fill in: Expected close, Appraised value.',
  );
  // Skipping past Underwriting still asks for what it requires.
  const closing = stageId(db, pipeline, 'closing');
  assert.match(
    messageOf(() => run(db, banker, 'deal.move', { id: deal, stageId: closing }, 1)),
    /Before Closing, fill in: Expected close, Appraised value/,
  );
  const won = db
    .prepare("SELECT id FROM pipeline_stages WHERE pipeline_id = ? AND kind = 'won'")
    .get(pipeline) as { id: string };
  run(db, MANAGER, 'pipeline.setStageRule', { stageId: won.id, field: 'amount' });
  assert.match(
    messageOf(() => run(db, banker, 'deal.win', { id: deal, closedAmountCents: 100 }, 1)),
    /Before Booked, fill in: Expected close, Appraised value, Amount\./,
  );
  run(
    db,
    banker,
    'deal.update',
    { id: deal, name: 'North deal', product: 'term_loan', expectedCloseOn: '2027-03-01' },
    1,
  );
  run(db, banker, 'customValue.set', { fieldId, recordId: deal, value: '650000' });
  const moved = run(db, banker, 'deal.move', { id: deal, stageId: underwriting }, 2);
  // Back is never blocked, nor losing or reopening.
  const discovery = stageId(db, pipeline, 'discovery');
  const back = run(db, banker, 'deal.move', { id: deal, stageId: discovery }, moved.version);
  db.prepare('UPDATE deals SET expected_close_on = NULL WHERE id = ?').run(deal);
  const lost = run(
    db,
    banker,
    'deal.lose',
    { id: deal, lostReason: 'chose_another_lender' },
    back.version,
  );
  run(db, actors.northManager, 'deal.reopen', { id: deal, stageId: discovery }, lost.version);
  // An importer is not blocked.
  const importer = { id: 'import:spreadsheet', name: 'Import', role: 'admin' as const };
  run(db, importer, 'deal.move', { id: deals.south, stageId: underwriting }, 1);
});

function attention(overrides: Partial<AttentionDeal>): AttentionDeal {
  return {
    id: 'd',
    name: 'Deal',
    company_id: 'c',
    company_name: 'Co',
    expected_close_on: null,
    next_step: 'Call',
    stage_entered_at: '2026-12-05T15:00:00.000Z',
    created_at: '2026-10-01T15:00:00.000Z',
    last_activity: '2026-12-05T15:00:00.000Z',
    stuck_after_days: null,
    stuck_stage_name: 'Underwriting',
    ...overrides,
  };
}

test("a stage's threshold decides stuck, the tip names it, and a young deal is never stuck", () => {
  const today = '2026-12-16';
  assert.equal(classifyDeal(attention({}), today).group, null);
  const ownDays = classifyDeal(attention({ stuck_after_days: 10 }), today);
  assert.equal(ownDays.group, 'stuck');
  assert.equal(
    stuckTip(ownDays.reasons),
    'Stuck: No activity in 11 days (Underwriting allows 10); In stage 11 days (Underwriting allows 10)',
  );
  // Defaults: 21 days without activity, 30 in the stage.
  const quiet = attention({
    last_activity: '2026-11-20T15:00:00.000Z',
    stage_entered_at: '2026-11-20T15:00:00.000Z',
  });
  assert.deepEqual(classifyDeal(quiet, today).reasons, [
    'No activity in 26 days (Underwriting allows 21)',
  ]);
  // Grace: a deal created 9 days ago with no activity and no next step is not stuck, even past close.
  const young = attention({
    created_at: '2026-12-07T15:00:00.000Z',
    stage_entered_at: '2026-12-07T15:00:00.000Z',
    last_activity: null,
    next_step: null,
    expected_close_on: '2026-12-10',
  });
  assert.equal(classifyDeal(young, today).group, 'closing');
  // A stage move counts as work: no activity yet, but moved 5 days ago, is not quiet.
  const moved = attention({ last_activity: null, stage_entered_at: '2026-12-11T15:00:00.000Z' });
  assert.equal(classifyDeal(moved, today).group, null);
});

test('the deal page shows guidance, what the next stage needs and Stuck; the board shows a refusal as a notice', async () => {
  const { db, deals, actors } = buildTeams();
  const pipeline = pipelineId(db);
  const discovery = stageId(db, pipeline, 'discovery');
  run(db, MANAGER, 'pipeline.setStageRule', { stageId: discovery, field: 'expected_close' });
  const lead = stageId(db, pipeline, 'lead');
  run(
    db,
    MANAGER,
    'pipeline.updateStage',
    { id: lead, name: 'Lead', stuckAfterDays: 10, guidance: 'Book a first meeting.' },
    1,
  );
  const fifteenDaysAgo = new Date(Date.now() - 15 * 86_400_000).toISOString();
  db.prepare('UPDATE deals SET created_at = ?, stage_entered_at = ?').run(OLD, fifteenDaysAgo);
  const web = await startClient(db);
  try {
    const page = (await web.get(actors.northBanker, `/deals/${deals.north}`)).text;
    assert.match(page, /Needed for Discovery<\/span>\s*Expected close/);
    assert.match(page, /Lead:<\/strong> Book a first meeting\./);
    assert.match(page, /role="tooltip"[^>]*>This deal: [^<]*\(Lead allows 10\)/);
    for (const path of ['/boards/commercial?owner=', '/pipeline', '/']) {
      assert.match((await web.get(actors.northBanker, path)).text, /Lead allows 10/, path);
    }
    const refused = await web.post(actors.northBanker, `/deals/${deals.north}/move`, {
      stageId: discovery,
      fromStageId: lead,
      expectedVersion: '1',
      returnTo: '/boards/commercial?owner=',
      _page: '/boards/commercial?owner=',
      _form: `/deals/${deals.north}/move`,
    });
    assert.equal(refused.status, 400);
    assert.match(refused.text, /Before Discovery, fill in: Expected close\./);
    assert.match(refused.text, /board-card/);
    const settings = (await web.get(actors.northManager, '/admin/pipelines')).text;
    assert.match(settings, /Requires Expected close/);
    assert.match(settings, /Stuck after 10 days/);
  } finally {
    web.close();
  }
});

test('Missing required fields lists an imported deal short of its stage, and never another team', async () => {
  const { db, deals, actors } = buildTeams();
  const { underwriting } = requireOnUnderwriting(db);
  const importer = { id: 'import:spreadsheet', name: 'Import', role: 'admin' as const };
  run(db, importer, 'deal.move', { id: deals.north, stageId: underwriting }, 1);
  run(db, importer, 'deal.move', { id: deals.east, stageId: underwriting }, 1);
  const path = '/reports/missing-fields';
  const north = (await crawl(db, actors.northManager, [path]))[path]!.text;
  assert.match(north, /North deal/);
  assert.match(north, /Expected close, Appraised value/);
  assert.doesNotMatch(north, /East deal/);
  const east = (await crawl(db, actors.eastManager, [path]))[path]!.text;
  assert.match(east, /East deal/);
  assert.doesNotMatch(east, /North deal/);
});

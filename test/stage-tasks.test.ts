import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { configuredToday } from '../src/dates.ts';
import { addBusinessDays } from '../src/sequences/schedule.ts';
import { pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, run, statusOf } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';
import type { TeamsFixture } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

type TaskRow = {
  id: string;
  title: string;
  type: string;
  owner_id: string | null;
  due_on: string;
  status: string;
  unit_id: string;
  system_key: string;
};

const TAX_RETURNS = 'Collect three years of tax returns';
const NEEDS_LIST = 'Send the needs list';

function tasksOf(db: DatabaseSync, dealId: string): TaskRow[] {
  return db
    .prepare('SELECT * FROM tasks WHERE deal_id = ? ORDER BY title')
    .all(dealId) as TaskRow[];
}

/** SBA lending, Application: tax returns for 7(a) only in 3 business days, the needs list today. */
function addApplicationTemplates(db: DatabaseSync, actor: Actor = MANAGER) {
  const sba = pipelineId(db, 'sba');
  const application = stageId(db, sba, 'application');
  const taxReturns = run(db, actor, 'stageTask.create', {
    stageId: application,
    title: TAX_RETURNS,
    taskType: 'document_request',
    dueBusinessDays: 3,
    assignee: 'deal_owner',
    products: ['sba_7a'],
  });
  const needsList = run(db, actor, 'stageTask.create', {
    stageId: application,
    title: NEEDS_LIST,
    taskType: 'email',
    dueBusinessDays: 0,
    assignee: 'deal_owner',
  });
  return { sba, application, taxReturns, needsList };
}

function sbaDeal(fixture: TeamsFixture, owner: Actor, product: string, ownerId?: string) {
  return run(fixture.db, owner, 'deal.create', {
    companyId: fixture.companyId,
    pipelineId: pipelineId(fixture.db, 'sba'),
    product,
    ...(ownerId === undefined ? {} : { ownerId }),
  });
}

/** Out-of-range days, unknown users or types, another pipeline's product and the lost stage. */
function refusesBadTemplates(db: DatabaseSync, input: Record<string, unknown>): void {
  const sba = pipelineId(db, 'sba');
  for (const bad of [
    { dueBusinessDays: 91 },
    { dueBusinessDays: -1 },
    { assignee: 'nobody' },
    { taskType: 'nonsense' },
    { products: ['term_loan'] },
    { stageId: stageId(db, sba, 'lost') },
  ]) {
    assert.equal(
      statusOf(() => run(db, MANAGER, 'stageTask.create', { ...input, ...bad })),
      400,
      JSON.stringify(bad),
    );
  }
}

test('managers and admins keep stage task templates, versioned and audited; bankers cannot', () => {
  const { db } = buildTeams();
  const sba = pipelineId(db, 'sba');
  const application = stageId(db, sba, 'application');
  const input = {
    stageId: application,
    title: 'Order the appraisal',
    taskType: 'other',
    dueBusinessDays: 5,
    assignee: 'deal_owner',
  };
  assert.equal(
    statusOf(() => run(db, BANKER, 'stageTask.create', input)),
    403,
  );
  const first = run(db, MANAGER, 'stageTask.create', input);
  const second = run(db, ADMIN, 'stageTask.create', { ...input, title: 'Pull credit' });
  refusesBadTemplates(db, input);
  const { id, version } = first;
  const fields = {
    title: input.title,
    taskType: input.taskType,
    dueBusinessDays: input.dueBusinessDays,
  };
  const updated = run(
    db,
    MANAGER,
    'stageTask.update',
    { ...fields, id, title: 'Order the appraisal now', assignee: ADMIN.id },
    version,
  );
  assert.equal(updated.version, 2);
  run(db, MANAGER, 'stageTask.move', { id: second.id, direction: 'up' }, second.version);
  const order = db
    .prepare('SELECT title FROM stage_task_templates WHERE stage_id = ? ORDER BY position')
    .all(application) as { title: string }[];
  assert.deepEqual(
    order.map((row) => row.title),
    ['Pull credit', 'Order the appraisal now'],
  );
  assert.equal(
    statusOf(() => run(db, MANAGER, 'stageTask.move', { id: second.id, direction: 'up' }, 2)),
    409,
  );
  const fresh = db.prepare('SELECT version FROM stage_task_templates WHERE id = ?').get(id) as {
    version: number;
  };
  run(db, ADMIN, 'stageTask.archive', { id }, fresh.version);
  const audited = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command LIKE 'stageTask.%'")
    .get() as { n: number };
  assert.equal(audited.n, 6);
});

test('a relationship pipeline takes templates for every company but no product limit', () => {
  const fixture = buildTeams();
  const { db } = fixture;
  const relationships = pipelineId(db, 'relationships');
  const target = stageId(db, relationships, 'target');
  const contacted = stageId(db, relationships, 'contacted');
  const base = { title: 'Book a first visit', taskType: 'call', dueBusinessDays: 2 };
  assert.equal(
    statusOf(() =>
      run(db, MANAGER, 'stageTask.create', {
        ...base,
        stageId: contacted,
        assignee: 'deal_owner',
        products: ['sba_7a'],
      }),
    ),
    400,
  );
  run(db, MANAGER, 'stageTask.create', { ...base, stageId: target, assignee: 'deal_owner' });
  run(db, MANAGER, 'stageTask.create', {
    ...base,
    title: 'Send the welcome letter',
    stageId: contacted,
    assignee: 'deal_owner',
  });
  const banker = fixture.actors.northBanker;
  const started = run(db, banker, 'deal.startRelationship', { companyId: fixture.companyId });
  assert.deepEqual(
    tasksOf(db, started.id).map((task) => task.title),
    ['Book a first visit'],
  );
  run(db, banker, 'deal.move', { id: started.id, stageId: contacted }, started.version);
  assert.equal(tasksOf(db, started.id).length, 2);
});

test('acceptance: entering Application opens the right tasks once, skipping a holiday', async () => {
  const fixture = buildTeams();
  const { db, actors } = fixture;
  const banker = actors.northBanker;
  const today = configuredToday();
  const holiday = addBusinessDays(today, 1);
  run(db, ADMIN, 'holiday.add', { date: holiday, name: 'Bank holiday' });
  const { sba, application } = addApplicationTemplates(db);
  const sevenA = sbaDeal(fixture, banker, 'sba_7a');
  const fiveOhFour = sbaDeal(fixture, banker, 'sba_504');
  assert.equal(tasksOf(db, sevenA.id).length, 0);
  const moved = run(db, banker, 'deal.move', { id: sevenA.id, stageId: application }, 1);
  run(db, banker, 'deal.move', { id: fiveOhFour.id, stageId: application }, 1);
  const opened = tasksOf(db, sevenA.id);
  assert.deepEqual(
    opened.map((task) => [task.title, task.type, task.owner_id, task.due_on]),
    [
      [TAX_RETURNS, 'document_request', banker.id, addBusinessDays(today, 3, new Set([holiday]))],
      [NEEDS_LIST, 'email', banker.id, today],
    ],
  );
  assert.notEqual(opened[0]?.due_on, addBusinessDays(today, 3));
  assert.deepEqual(
    tasksOf(db, fiveOhFour.id).map((task) => task.title),
    [NEEDS_LIST],
  );
  // Back and forward again: nothing opens twice.
  const back = run(
    db,
    banker,
    'deal.move',
    { id: sevenA.id, stageId: stageId(db, sba, 'prequalification') },
    moved.version,
  );
  run(db, banker, 'deal.move', { id: sevenA.id, stageId: application }, back.version);
  assert.equal(tasksOf(db, sevenA.id).length, 2);
  // The deal and the owner's Today list them; the Changes card and the audit say the move opened them.
  const audit = db
    .prepare(
      "SELECT count(*) AS n FROM audit_log WHERE command = 'deal.move' AND record_type = 'task'",
    )
    .get() as { n: number };
  assert.equal(audit.n, 3);
  const client = await startClient(db);
  try {
    const todayPage = await client.get(banker, '/');
    assert.match(todayPage.text, /Collect three years of tax returns/);
    const dealPage = await client.get(banker, `/deals/${sevenA.id}`);
    assert.match(dealPage.text, /Opened task: Collect three years of tax returns/);
    assert.match(dealPage.text, /Opened task: Send the needs list/);
    const report = await client.get(MANAGER, '/admin/audit?command=deal.move');
    assert.equal(report.status, 200);
    assert.match(report.text, /Send the needs list/);
  } finally {
    client.close();
  }
});

test('an unassigned deal gets tasks with no owner in its team; its first owner takes them over', () => {
  const fixture = buildTeams();
  const { db, actors, units } = fixture;
  const { application } = addApplicationTemplates(db);
  const banker = actors.northBanker;
  const deal = sbaDeal(fixture, banker, 'sba_504', '');
  run(db, banker, 'deal.move', { id: deal.id, stageId: application }, 1);
  const [task] = tasksOf(db, deal.id);
  assert.equal(task?.owner_id, null);
  assert.equal(task?.unit_id, units.north);
  // A banker takes it for themselves, never for someone else.
  const other = actors.northManager;
  assert.equal(
    statusOf(() => run(db, banker, 'task.reassign', { id: task!.id, ownerId: other.id }, 1)),
    403,
  );
  const second = sbaDeal(fixture, banker, 'sba_504', '');
  run(db, banker, 'deal.move', { id: second.id, stageId: application }, 1);
  const dealRow = db.prepare('SELECT version FROM deals WHERE id = ?').get(second.id) as {
    version: number;
  };
  run(
    db,
    actors.northManager,
    'deal.setOwner',
    { id: second.id, ownerId: banker.id },
    dealRow.version,
  );
  assert.equal(tasksOf(db, second.id)[0]?.owner_id, banker.id);
  run(db, banker, 'task.reassign', { id: task!.id, ownerId: banker.id }, 1);
  assert.equal(tasksOf(db, deal.id)[0]?.owner_id, banker.id);
});

test('archiving a template leaves its open tasks; imports open none; a win opens the won stage', () => {
  const fixture = buildTeams();
  const { db, actors } = fixture;
  const banker = actors.northBanker;
  const { sba, application, needsList } = addApplicationTemplates(db);
  const first = sbaDeal(fixture, banker, 'sba_504');
  run(db, banker, 'deal.move', { id: first.id, stageId: application }, 1);
  run(db, MANAGER, 'stageTask.archive', { id: needsList.id }, needsList.version);
  assert.equal(tasksOf(db, first.id)[0]?.status, 'open');
  const later = sbaDeal(fixture, banker, 'sba_504');
  run(db, banker, 'deal.move', { id: later.id, stageId: application }, 1);
  assert.equal(tasksOf(db, later.id).length, 0);
  // An importer moves a deal in: nothing opens.
  run(db, MANAGER, 'stageTask.create', {
    stageId: application,
    title: 'Order the appraisal',
    taskType: 'other',
    dueBusinessDays: 1,
    assignee: 'deal_owner',
  });
  const importer: Actor = { id: 'import:spreadsheet', name: 'Import', role: 'admin' };
  const imported = sbaDeal(fixture, banker, 'sba_504');
  run(db, importer, 'deal.move', { id: imported.id, stageId: application }, 1);
  assert.equal(tasksOf(db, imported.id).length, 0);
  // The won stage is where onboarding checklists live. The deal was already in Application when
  // the appraisal template was added, so only the won stage's task opens.
  const funded = stageId(db, sba, 'funded');
  run(db, MANAGER, 'stageTask.create', {
    stageId: funded,
    title: 'Send the welcome packet',
    taskType: 'email',
    dueBusinessDays: 2,
    assignee: 'deal_owner',
  });
  const version = db.prepare('SELECT version FROM deals WHERE id = ?').get(later.id) as {
    version: number;
  };
  run(db, banker, 'deal.win', { id: later.id, closedAmountCents: 100_000 }, version.version);
  assert.deepEqual(
    tasksOf(db, later.id).map((task) => task.title),
    ['Send the welcome packet'],
  );
});

test("a walled team's stage task never reaches another team's banker", async () => {
  const fixture = buildTeams();
  const { db, actors } = fixture;
  const { application } = addApplicationTemplates(db);
  const eastDeal = sbaDeal(fixture, actors.eastBanker, 'sba_504');
  run(db, actors.eastBanker, 'deal.move', { id: eastDeal.id, stageId: application }, 1);
  const [task] = tasksOf(db, eastDeal.id);
  assert.ok(task);
  const client = await startClient(db);
  try {
    const team = await client.get(actors.northBanker, '/tasks?tab=team&owner=');
    assert.equal(team.status, 200);
    assert.doesNotMatch(team.text, /Send the needs list/);
    const unassigned = await client.get(actors.northManager, '/tasks?tab=team&owner=unassigned');
    assert.doesNotMatch(unassigned.text, /Send the needs list/);
    const page = await client.get(actors.northBanker, `/tasks/${task.id}`);
    assert.equal(page.status, 404);
    const eastPage = await client.get(actors.eastBanker, `/tasks/${task.id}`);
    assert.match(eastPage.text, /The deal entering Application/);
    const admin = await client.get(actors.northBanker, '/admin/pipelines');
    assert.notEqual(admin.status, 200);
  } finally {
    client.close();
  }
});

test('Settings, Pipelines lists the templates and adds one from the form', async () => {
  const { db } = buildTeams();
  const { application } = addApplicationTemplates(db);
  const client = await startClient(db);
  try {
    const page = await client.get(MANAGER, '/admin/pipelines');
    assert.match(page.text, /Tasks opened on entering this stage \(2\)/);
    assert.match(page.text, /Document request · due in 3 business days · to the deal owner/);
    assert.match(page.text, /SBA 7\(a\) only/);
    const posted = await client.post(MANAGER, `/admin/pipelines/stages/${application}/tasks`, {
      title: 'Order the appraisal',
      taskType: 'other',
      dueBusinessDays: '5',
      assignee: 'deal_owner',
    });
    assert.equal(posted.status, 303);
    assert.match(posted.location ?? '', /saved=log&add=tasks-/);
    const after = await client.get(MANAGER, posted.location ?? '');
    assert.match(after.text, /Saved\./);
    assert.match(after.text, /Tasks opened on entering this stage \(3\)/);
  } finally {
    client.close();
  }
});

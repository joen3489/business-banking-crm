import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { companyTasksPanel, dealTasksPanel } from '../src/http/pages/task-panels.ts';
import { count, run, statusOf } from './helpers.ts';
import { buildTeams, crawl, unguardedSql } from './sight-harness.ts';
import type { Page, TeamsFixture } from './sight-harness.ts';

type Fixture = TeamsFixture & { tasks: { north: string; south: string; east: string } };

function build(): Fixture {
  const fixture = buildTeams();
  const { db, actors, deals, companyId } = fixture;
  const make = (actor: Actor, title: string, dealId: string) =>
    run(db, actor, 'task.create', { title, dealId, companyId }).id;
  const tasks = {
    north: make(actors.northBanker, 'North call', deals.north),
    south: make(actors.southBanker, 'South call', deals.south),
    east: make(actors.eastBanker, 'East secret call', deals.east),
  };
  return { ...fixture, tasks };
}

function paths(fixture: Fixture): string[] {
  const east = fixture.actors.eastBanker.id;
  return [
    '/tasks',
    '/tasks?tab=team',
    '/tasks?tab=created',
    '/tasks?tab=done',
    `/tasks?tab=team&owner=${east}`,
    `/tasks?tab=done&owner=${east}`,
    '/tasks.csv?tab=team',
    `/tasks.csv?tab=team&owner=${east}`,
    `/tasks/new?dealId=${fixture.deals.east}`,
    '/tasks/new',
    `/tasks/${fixture.tasks.north}`,
  ];
}

function panels(fixture: Fixture, viewer: Actor): string {
  const { db, companyId, deals } = fixture;
  return steady(
    [
      String(companyTasksPanel(db, viewer, companyId)),
      String(dealTasksPanel(db, viewer, deals.north)),
    ].join('\n'),
  );
}

function eastChanges(fixture: Fixture): void {
  const { db, actors, deals, companyId, tasks } = fixture;
  const east = actors.eastBanker;
  const made = run(db, east, 'task.create', {
    title: 'East follow-up',
    dealId: deals.east,
    companyId,
    dueOn: '2026-01-01',
  });
  run(db, east, 'task.snooze', { id: tasks.east, until: 'next_week' }, 1);
  run(db, east, 'task.complete', { id: made.id }, 1);
  run(db, east, 'task.create', { title: 'East company-only', companyId });
}

/** Per-session tokens and form keys differ on every fetch; everything else must match byte for byte. */
async function fetchAll(
  fixture: Fixture,
  viewer: Actor,
  list: string[],
): Promise<Record<string, Page>> {
  const pages = await crawl(fixture.db, viewer, list);
  for (const page of Object.values(pages)) {
    page.text = steady(page.text);
  }
  return pages;
}

function steady(text: string): string {
  return text
    .replace(/(name="(?:_csrf|idempotencyKey)" value=")[^"]*/g, '$1')
    .replace(/suggest-(\w+)-\d+/g, 'suggest-$1');
}

function ownerOf(fixture: Fixture, id: string): string {
  const row = fixture.db.prepare('SELECT owner_id FROM tasks WHERE id = ?').get(id) as {
    owner_id: string;
  };
  return row.owner_id;
}

test('a North viewer sees byte-identical task pages whatever East does', async () => {
  const fixture = build();
  const { actors } = fixture;
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = new Map<string, Record<string, Page>>();
  for (const viewer of viewers) {
    before.set(viewer.id, await fetchAll(fixture, viewer, paths(fixture)));
  }
  const panelsBefore = panels(fixture, actors.northBanker);
  eastChanges(fixture);
  for (const viewer of viewers) {
    assert.deepEqual(await fetchAll(fixture, viewer, paths(fixture)), before.get(viewer.id));
  }
  assert.equal(panels(fixture, actors.northBanker), panelsBefore);
  const team = before.get(actors.northBanker.id)!['/tasks?tab=team']!;
  assert.match(team.text, /North call/);
  assert.match(team.text, /South call/);
  assert.doesNotMatch(team.text, /East/);
});

test('positive control: a South change does reach North pages', async () => {
  const fixture = build();
  const { db, actors, deals, companyId } = fixture;
  const before = await fetchAll(fixture, actors.northBanker, paths(fixture));
  const extra = { title: 'South extra', dealId: deals.south, companyId };
  run(db, actors.southBanker, 'task.create', extra);
  const after = await fetchAll(fixture, actors.northBanker, paths(fixture));
  assert.notDeepEqual(after['/tasks?tab=team'], before['/tasks?tab=team']);
  assert.notDeepEqual(after['/tasks.csv?tab=team'], before['/tasks.csv?tab=team']);
  assert.match(after['/tasks?tab=team']!.text, /South extra/);
});

test('an East task answers 404 outside its wall, like a missing task', async () => {
  const fixture = build();
  const { db, actors, tasks } = fixture;
  const missing = '00000000-0000-4000-8000-0000000000aa';
  const pages = await fetchAll(fixture, actors.northManager, [
    `/tasks/${tasks.east}`,
    `/tasks/${missing}`,
  ]);
  assert.equal(pages[`/tasks/${tasks.east}`]!.status, 404);
  const shown = (id: string) => pages[`/tasks/${id}`]!.text.replaceAll(id, 'ID');
  assert.equal(shown(tasks.east), shown(missing));
  const east = await crawl(db, actors.eastBanker, [`/tasks/${tasks.east}`, '/tasks?tab=team']);
  assert.equal(east[`/tasks/${tasks.east}`]!.status, 200);
  assert.doesNotMatch(east['/tasks?tab=team']!.text, /North call/);
});

test('every task read carries the sight marker', async () => {
  const fixture = build();
  const { db, actors } = fixture;
  const found = await unguardedSql(db, async () => {
    await fetchAll(fixture, actors.northBanker, paths(fixture));
    panels(fixture, actors.northBanker);
  });
  // The sidebar badge count (navCounts) belongs to the navigation brief.
  assert.deepEqual(
    found.filter((sql) => !sql.startsWith('SELECT count(*) AS n FROM tasks WHERE status')),
    [],
  );
});

test('a visible task never names a deal the viewer cannot see', () => {
  const fixture = build();
  const { db, actors, deals, tasks } = fixture;
  db.prepare('UPDATE tasks SET deal_id = ? WHERE id = ?').run(deals.east, tasks.north);
  const html = panels(fixture, actors.northBanker);
  assert.match(html, /North call/);
  assert.doesNotMatch(html, /East deal/);
  assert.equal(html.includes(deals.east), false);
});

test('commands on an East task are 404 for North, with no audit row', () => {
  const { db, actors, tasks } = build();
  const audits = count(db, 'audit_log');
  const attempts: Array<[string, Record<string, unknown>]> = [
    ['task.update', { id: tasks.east, title: 'x', type: 'other', priority: 'low' }],
    ['task.complete', { id: tasks.east }],
    ['task.snooze', { id: tasks.east, until: 'tomorrow' }],
    ['task.cancel', { id: tasks.east }],
    ['task.reassign', { id: tasks.east, ownerId: actors.northBanker.id }],
  ];
  for (const actor of [actors.northBanker, actors.northManager]) {
    for (const [name, input] of attempts) {
      assert.equal(
        statusOf(() => run(db, actor, name, input, 1)),
        404,
        name,
      );
    }
  }
  assert.equal(count(db, 'audit_log'), audits);
});

test('creating a task on an East deal is 404 for North', () => {
  const { db, actors, deals } = build();
  const status = statusOf(() =>
    run(db, actors.northBanker, 'task.create', { title: 'Nosy', dealId: deals.east }),
  );
  assert.equal(status, 404);
});

test('reassigning to a user who cannot see the deal is refused', () => {
  const fixture = build();
  const { db, actors, tasks } = fixture;
  const audits = count(db, 'audit_log');
  const input = { id: tasks.north, ownerId: actors.eastBanker.id };
  const status = statusOf(() => run(db, actors.northManager, 'task.reassign', input, 1));
  assert.equal(status, 400);
  assert.equal(count(db, 'audit_log'), audits);
  assert.equal(ownerOf(fixture, tasks.north), actors.northBanker.id);
});

test('reassigning to a user in another open team works', () => {
  const fixture = build();
  const { db, actors, tasks } = fixture;
  const input = { id: tasks.north, ownerId: actors.southBanker.id };
  run(db, actors.northManager, 'task.reassign', input, 1);
  assert.equal(ownerOf(fixture, tasks.north), actors.southBanker.id);
});

test('creating a task owned by someone who cannot see it is refused', () => {
  const { db, actors, deals, companyId } = build();
  const audits = count(db, 'audit_log');
  const east = actors.eastBanker.id;
  const onDeal = { title: 'Hand over', dealId: deals.north, ownerId: east };
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'task.create', onDeal)),
    400,
  );
  const companyOnly = { title: 'Hand over', companyId, ownerId: east };
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'task.create', companyOnly)),
    400,
  );
  assert.equal(count(db, 'audit_log'), audits);
});

test('the reassign form offers only people who can see the task', async () => {
  const fixture = build();
  const { db, actors, tasks } = fixture;
  const page = await crawl(db, actors.northManager, [`/tasks/${tasks.north}`]);
  const text = page[`/tasks/${tasks.north}`]!.text;
  assert.match(text, /south-banker/);
  assert.doesNotMatch(text, /east-banker/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TeamsFixture } from './sight-harness.ts';
import { sightOf } from '../src/auth/sight.ts';
import { loadDealDetail } from '../src/http/pages/deal-data.ts';
import { dealEvents } from '../src/http/pages/deal-events-data.ts';
import { contactDealsPanel, dealContactsPanel } from '../src/http/pages/deal-contacts.ts';
import { companyDealsPanel } from '../src/http/pages/deal-panels.ts';
import { priorFollowUps } from '../src/http/pages/follow-up-form.ts';
import { buildTeams, crawl, steadyLogClock, unguardedSql } from './sight-harness.ts';
import { pipelineId, stageId } from './deal-helpers.ts';
import { count, run, statusOf } from './helpers.ts';

const CONTACT_INPUT = { firstName: 'Sam', lastName: 'Shared' };

/** JSON replacer that blanks the log forms' prefilled current minute in page text. */
function clockFree(key: string, value: unknown): unknown {
  return key === 'text' && typeof value === 'string' ? steadyLogClock(value) : value;
}

/** Pages with the per-session CSRF token blanked, so two crawls compare byte for byte. */
function stable(crawls: unknown): unknown {
  return JSON.parse(
    JSON.stringify(crawls, clockFree)
      .replaceAll(/name=\\"(_csrf|idempotencyKey)\\" value=\\"[0-9a-f-]+\\"/g, 'token')
      .replaceAll(/suggest-(\w+)-\d+/g, 'suggest-$1'),
  );
}

function paths(fixture: TeamsFixture, contactId: string): string[] {
  const { actors } = fixture;
  return [
    '/deals',
    '/deals?status=all',
    `/deals?status=all&owner=${actors.eastBanker.id}`,
    '/deals?status=all&q=East',
    '/deals.csv?status=all',
    '/boards',
    '/boards/commercial',
    '/boards/commercial?owner=unassigned&close=quarter',
    `/companies/${fixture.companyId}`,
    `/contacts/${contactId}`,
    `/deals/${fixture.deals.north}`,
    `/deals/${fixture.deals.south}`,
  ];
}

function setup() {
  const fixture = buildTeams();
  const { db, actors, deals } = fixture;
  const contact = run(db, actors.northBanker, 'contact.create', CONTACT_INPUT);
  for (const [banker, deal] of [
    [actors.northBanker, deals.north],
    [actors.southBanker, deals.south],
    [actors.eastBanker, deals.east],
  ] as const) {
    run(db, banker, 'dealContact.add', {
      dealId: deal,
      contactId: contact.id,
      role: 'decision_maker',
    });
  }
  return { fixture, contactId: contact.id };
}

/** East work of every kind the deals module writes. */
function eastWorks(fixture: TeamsFixture): void {
  const { db, actors, deals, companyId } = fixture;
  const east = actors.eastBanker;
  const created = run(db, east, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db),
    name: 'East second deal',
    product: 'equipment',
    requestedAmountCents: 9_900_000,
  });
  const stage = stageId(db, pipelineId(db), 'underwriting');
  run(db, east, 'deal.move', { id: deals.east, stageId: stage }, 1);
  run(
    db,
    east,
    'deal.update',
    { id: deals.east, name: 'East deal renamed', product: 'term_loan', amountCents: 5_000_000 },
    2,
  );
  run(db, east, 'deal.win', { id: created.id, closedAmountCents: 9_900_000 }, 1);
}

test('a North viewer sees byte-identical deal pages while East works', async () => {
  const { fixture, contactId } = setup();
  const { db, actors } = fixture;
  const list = paths(fixture, contactId);
  const before = await Promise.all(
    [actors.northBanker, actors.northManager, actors.northAnalyst].map((viewer) =>
      crawl(db, viewer, list),
    ),
  );
  assert.equal(before[0]?.['/deals']?.status, 200);
  assert.ok(!before[0]?.['/deals?status=all']?.text.includes('East deal'));
  eastWorks(fixture);
  const after = await Promise.all(
    [actors.northBanker, actors.northManager, actors.northAnalyst].map((viewer) =>
      crawl(db, viewer, list),
    ),
  );
  assert.deepEqual(stable(after), stable(before));
});

test('the same work by South changes North pages (positive control)', async () => {
  const { fixture, contactId } = setup();
  const { db, actors, deals } = fixture;
  const list = paths(fixture, contactId);
  const before = await crawl(db, actors.northBanker, list);
  const stage = stageId(db, pipelineId(db), 'underwriting');
  run(db, actors.southBanker, 'deal.move', { id: deals.south, stageId: stage }, 1);
  const after = await crawl(db, actors.northBanker, list);
  assert.notEqual(after['/boards/commercial']?.text, before['/boards/commercial']?.text);
  assert.notEqual(after['/deals?status=all']?.text, before['/deals?status=all']?.text);
});

test('a hidden deal is a 404 and its name appears nowhere', async () => {
  const { fixture, contactId } = setup();
  const { db, actors, deals } = fixture;
  const pages = await crawl(db, actors.northBanker, [
    `/deals/${deals.east}`,
    ...paths(fixture, contactId),
  ]);
  assert.equal(pages[`/deals/${deals.east}`]?.status, 404);
  assert.equal(pages[`/deals/${deals.north}`]?.status, 200);
  for (const [path, page] of Object.entries(pages)) {
    assert.ok(!page.text.includes('East deal'));
    assert.ok(path.includes(deals.east) || !page.text.includes(deals.east), path);
  }
  const east = await crawl(db, actors.eastBanker, [`/deals/${deals.east}`, '/deals?status=all']);
  assert.equal(east[`/deals/${deals.east}`]?.status, 200);
  assert.ok(east['/deals?status=all']?.text.includes('East deal'));
  assert.ok(!east['/deals?status=all']?.text.includes('North deal'));
});

test('the deal page names its team', async () => {
  const { fixture } = setup();
  const path = `/deals/${fixture.deals.east}`;
  const pages = await crawl(fixture.db, fixture.actors.eastBanker, [path]);
  assert.match(pages[path]?.text ?? '', /Team<\/dt>\s*<dd>East/);
});

test('every query of the deals and boards pages and panels carries the sight marker', async () => {
  const { fixture, contactId } = setup();
  const { db, actors, deals, companyId } = fixture;
  const viewer = actors.northBanker;
  const listPaths = ['/deals?status=all', '/deals.csv?status=all', '/boards/commercial'];
  const lists = await unguardedSql(db, () => crawl(db, viewer, listPaths));
  const panels = await unguardedSql(db, () => {
    dealContactsPanel(db, viewer, deals.north);
    contactDealsPanel(db, viewer, contactId);
    companyDealsPanel(db, viewer, companyId);
    priorFollowUps(db, viewer, deals.north);
    loadDealDetail(db, sightOf(db, viewer), deals.north);
    dealEvents(db, { deal: deals.north }, { limit: 10 }, sightOf(db, viewer));
  });
  assert.deepEqual([...lists, ...panels], []);
});

test('deal commands on an East deal are 404 for North and leave no trace', () => {
  const { fixture, contactId } = setup();
  const { db, actors, deals } = fixture;
  const audits = count(db, 'audit_log');
  const stage = stageId(db, pipelineId(db), 'underwriting');
  const someone = contactId;
  const attempts: Array<[string, Record<string, unknown>]> = [
    ['deal.move', { id: deals.east, stageId: stage }],
    ['deal.win', { id: deals.east, closedAmountCents: 100 }],
    ['deal.lose', { id: deals.east, lostReason: 'withdrew' }],
    ['deal.setOwner', { id: deals.east, ownerId: actors.northBanker.id }],
    ['deal.setPrimaryContact', { id: deals.east, contactId: someone }],
    ['dealContact.add', { dealId: deals.east, contactId: someone, role: 'decision_maker' }],
    ['dealContact.remove', { dealId: deals.east, contactId: someone, role: 'decision_maker' }],
  ];
  for (const actor of [actors.northBanker, actors.northManager]) {
    for (const [command, input] of attempts) {
      assert.equal(
        statusOf(() => run(db, actor, command, input, command.startsWith('deal.') ? 1 : undefined)),
        404,
        command,
      );
    }
  }
  const reopen = { id: deals.east, stageId: stage };
  assert.equal(
    statusOf(() => run(db, actors.northManager, 'deal.reopen', reopen, 1)),
    404,
  );
  assert.equal(count(db, 'audit_log'), audits);
});

test('a hand-off moves the deal with its tasks and notes and hides it from the giver', async () => {
  const { fixture } = setup();
  const { db, actors, deals, units } = fixture;
  run(db, actors.northBanker, 'task.create', { title: 'Call back', dealId: deals.north });
  run(db, actors.northBanker, 'activity.log', {
    kind: 'note',
    subject: 'North private note',
    dealId: deals.north,
    occurredAt: '2026-12-01T15:00:00Z',
  });
  const handOff = { id: deals.north, ownerId: actors.eastBanker.id, confirmLeavesSight: true };
  run(db, actors.northManager, 'deal.setOwner', handOff, 1);
  const unitOf = (sql: string, id: string) =>
    (db.prepare(sql).get(id) as { unit_id: string }).unit_id;
  assert.equal(unitOf('SELECT unit_id FROM deals WHERE id = ?', deals.north), units.east);
  assert.equal(unitOf('SELECT unit_id FROM tasks WHERE deal_id = ?', deals.north), units.east);
  const noteSql = "SELECT unit_id FROM activities WHERE subject = 'North private note' AND ? <> ''";
  assert.equal(unitOf(noteSql, 'x'), units.east);
  const audit = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'deal' AND record_id = ?")
    .get(deals.north) as { n: number };
  assert.equal(audit.n, 1);
  const path = `/deals/${deals.north}`;
  const gone = await crawl(db, actors.northBanker, [path, '/deals?status=all']);
  assert.equal(gone[path]?.status, 404);
  assert.ok(!gone['/deals?status=all']?.text.includes('North deal'));
  const taken = await crawl(db, actors.eastBanker, [path]);
  assert.equal(taken[path]?.status, 200);
});

test('unassigning keeps the team; a banker takes only an unowned deal', () => {
  const { fixture } = setup();
  const { db, actors, deals, units } = fixture;
  run(db, actors.northManager, 'deal.setOwner', { id: deals.north, ownerId: null }, 1);
  const row = db.prepare('SELECT unit_id FROM deals WHERE id = ?').get(deals.north) as {
    unit_id: string;
  };
  assert.equal(row.unit_id, units.north);
  const grab = { id: deals.south, ownerId: actors.northBanker.id };
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'deal.setOwner', grab, 1)),
    403,
  );
  run(
    db,
    actors.northBanker,
    'deal.setOwner',
    { id: deals.north, ownerId: actors.northBanker.id },
    2,
  );
});

test('a manager outside their line acts as a banker: no reassigning, no reopening', () => {
  const { fixture } = setup();
  const { db, actors, deals } = fixture;
  const grab = { id: deals.south, ownerId: actors.northBanker.id };
  assert.equal(
    statusOf(() => run(db, actors.northManager, 'deal.setOwner', grab, 1)),
    403,
  );
  run(db, actors.southBanker, 'deal.win', { id: deals.south, closedAmountCents: 100 }, 1);
  const stage = stageId(db, pipelineId(db), 'underwriting');
  assert.equal(
    statusOf(() =>
      run(db, actors.northManager, 'deal.reopen', { id: deals.south, stageId: stage }, 2),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, actors.eastManager, 'deal.reopen', { id: deals.east, stageId: stage }, 1),
    ),
    409,
  );
});

test('a new deal cannot be given to a team the creator cannot see', () => {
  const { fixture } = setup();
  const { db, actors, companyId } = fixture;
  const input = { companyId, pipelineId: pipelineId(db), product: 'term_loan' };
  const toEast = { ...input, ownerId: actors.eastBanker.id };
  const toSouth = { ...input, ownerId: actors.southBanker.id };
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'deal.create', toEast)),
    404,
  );
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'deal.create', toSouth)),
    0,
  );
});

test('a closed East deal stays out of North board summaries', async () => {
  const { fixture } = setup();
  const { db, actors, deals } = fixture;
  const before = await crawl(db, actors.northBanker, ['/boards/commercial']);
  run(db, actors.eastBanker, 'deal.win', { id: deals.east, closedAmountCents: 77_700_000 }, 1);
  const after = await crawl(db, actors.northBanker, ['/boards/commercial']);
  assert.deepEqual(stable(after), stable(before));
  const east = await crawl(db, actors.eastBanker, ['/boards/commercial']);
  assert.ok(east['/boards/commercial']?.text.includes('$777,000'));
});

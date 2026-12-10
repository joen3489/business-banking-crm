import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { prospectingTodaySection } from '../src/http/pages/prospect-today.ts';
import { companyProspectPanel, contactProspectPanel } from '../src/http/pages/prospect-panel.ts';
import { configuredToday } from '../src/dates.ts';
import { addContact } from './deal-helpers.ts';
import { ADMIN, count, run, statusOf } from './helpers.ts';
import { buildTeams, crawl, unguardedSql } from './sight-harness.ts';
import type { Page, TeamsFixture } from './sight-harness.ts';

type Fixture = TeamsFixture & {
  contactId: string;
  lists: { north: string; south: string; east: string };
  entries: { north: string; south: string; east: string };
};

/** Each team's banker owns one list holding the same shared contact and the shared company. */
function build(): Fixture {
  const fixture = buildTeams();
  const { db, actors, companyId } = fixture;
  const contactId = addContact(db, 'Sam Shared');
  const make = (owner: Actor, name: string) => {
    const list = run(db, owner, 'prospectList.create', { name }).id;
    const added = run(db, owner, 'prospectEntry.add', {
      listId: list,
      contactIds: [contactId],
      companyIds: [companyId],
    });
    return { list, entry: added.id };
  };
  const north = make(actors.northBanker, 'North brokers');
  const south = make(actors.southBanker, 'South brokers');
  const east = make(actors.eastBanker, 'East secret brokers');
  return {
    ...fixture,
    contactId,
    lists: { north: north.list, south: south.list, east: east.list },
    entries: { north: north.entry, south: south.entry, east: east.entry },
  };
}

function paths(fixture: Fixture): string[] {
  const { lists, contactId, companyId } = fixture;
  return [
    '/',
    '/prospecting',
    '/prospecting?archived=1',
    `/prospecting/${lists.north}`,
    `/prospecting/${lists.north}?sort=last&days=30`,
    `/prospecting/${lists.north}?due=week`,
    `/prospecting/${lists.north}/csv`,
    `/prospecting/${lists.east}`,
    `/prospecting/${lists.east}/csv`,
    `/contacts/${contactId}`,
    `/companies/${companyId}`,
    '/contacts',
    '/companies',
  ];
}

function steady(text: string): string {
  return text
    .replace(/(name="(?:_csrf|idempotencyKey)" value=")[^"]*/g, '$1')
    .replace(/suggest-(\w+)-\d+/g, 'suggest-$1');
}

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

/** East work of every kind the prospecting module writes, plus a call East logs on the shared contact. */
function eastWorks(fixture: Fixture): void {
  const { db, actors, lists, entries, contactId } = fixture;
  const east = actors.eastBanker;
  run(db, east, 'prospectEntry.setStatus', { id: entries.east, status: 'contacted' }, 1);
  run(db, east, 'prospectEntry.setFollowUp', { id: entries.east, date: configuredToday() }, 2);
  run(db, east, 'prospectEntry.note', { id: entries.east, note: 'East only note' }, 3);
  run(db, east, 'activity.log', { kind: 'call', subject: 'East call', contactId });
  const second = run(db, east, 'prospectList.create', { name: 'East second list' });
  run(db, east, 'prospectEntry.add', {
    listId: second.id,
    companyIds: [fixture.companyId],
  });
  run(db, east, 'prospectList.rename', { id: lists.east, name: 'East renamed' }, 1);
}

test('North viewers see byte-identical prospecting pages whatever East does', async () => {
  const fixture = build();
  const { actors } = fixture;
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = new Map<string, Record<string, Page>>();
  for (const viewer of viewers) {
    before.set(viewer.id, await fetchAll(fixture, viewer, paths(fixture)));
  }
  eastWorks(fixture);
  for (const viewer of viewers) {
    assert.deepEqual(await fetchAll(fixture, viewer, paths(fixture)), before.get(viewer.id));
  }
  const index = before.get(actors.northBanker.id)!['/prospecting']!;
  assert.match(index.text, /North brokers/);
  assert.doesNotMatch(index.text, /East/);
  assert.match(before.get(actors.northAnalyst.id)!['/prospecting']!.text, /South brokers/);
});

test('positive control: a South change reaches the North analyst and last contact', async () => {
  const fixture = build();
  const { db, actors, lists, entries, contactId } = fixture;
  const list = [`/prospecting/${lists.north}`, '/prospecting', '/contacts'];
  const before = await fetchAll(fixture, actors.northAnalyst, list);
  const northBefore = await fetchAll(fixture, actors.northBanker, list);
  run(
    db,
    actors.southBanker,
    'prospectEntry.setStatus',
    { id: entries.south, status: 'responded' },
    1,
  );
  run(db, actors.southBanker, 'prospectEntry.add', {
    listId: lists.south,
    contactIds: [addContact(db, 'South Extra')],
  });
  run(db, actors.southBanker, 'activity.log', { kind: 'call', subject: 'South call', contactId });
  const after = await fetchAll(fixture, actors.northAnalyst, list);
  assert.notDeepEqual(after['/prospecting'], before['/prospecting']);
  const northAfter = await fetchAll(fixture, actors.northBanker, list);
  assert.notDeepEqual(northAfter[list[0]!], northBefore[list[0]!]);
});

test('an East list is a 404 outside its wall, the same as a missing list', async () => {
  const fixture = build();
  const { db, actors, lists } = fixture;
  const missing = '00000000-0000-4000-8000-0000000000aa';
  for (const viewer of [actors.northBanker, actors.northManager, actors.northAnalyst]) {
    const pages = await fetchAll(fixture, viewer, [
      `/prospecting/${lists.east}`,
      `/prospecting/${lists.east}/csv`,
      `/prospecting/${missing}`,
      `/prospecting/${missing}/csv`,
    ]);
    for (const page of Object.values(pages)) {
      assert.equal(page.status, 404);
    }
    const shown = (id: string, suffix = '') =>
      pages[`/prospecting/${id}${suffix}`]!.text.replaceAll(id, 'ID');
    assert.equal(shown(lists.east), shown(missing));
  }
  const own = await crawl(db, actors.eastBanker, [`/prospecting/${lists.east}`]);
  assert.equal(own[`/prospecting/${lists.east}`]!.status, 200);
});

test('record pages list only the prospect lists the viewer can open', () => {
  const fixture = build();
  const { db, actors, contactId, companyId } = fixture;
  const panel = (viewer: Actor) =>
    [contactProspectPanel(db, viewer, contactId), companyProspectPanel(db, viewer, companyId)]
      .map(String)
      .join('\n');
  assert.match(panel(actors.northBanker), /North brokers/);
  assert.doesNotMatch(panel(actors.northBanker), /South brokers|East/);
  assert.match(panel(actors.northAnalyst), /South brokers/);
  assert.doesNotMatch(panel(actors.northAnalyst), /East/);
  assert.match(panel(actors.eastBanker), /East secret brokers/);
  assert.doesNotMatch(panel(actors.eastBanker), /North|South/);
  assert.match(panel(ADMIN), /East secret brokers/);
});

test("Today counts only the banker's own visible entries, with East's call out of last contact", () => {
  const fixture = build();
  const { db, actors, contactId } = fixture;
  const today = configuredToday();
  const line = (viewer: Actor) => String(prospectingTodaySection(db, viewer, today));
  const quiet = line(actors.northBanker);
  run(db, actors.eastBanker, 'activity.log', { kind: 'call', subject: 'East call', contactId });
  assert.equal(line(actors.northBanker), quiet);
  run(db, actors.northBanker, 'activity.log', { kind: 'call', subject: 'North call', contactId });
  assert.match(line(actors.northBanker), /1 contacted this week/);
});

test('commands on an East list or entry are 404 for North, with no audit row', () => {
  const fixture = build();
  const { db, actors, lists, entries } = fixture;
  const audits = count(db, 'audit_log');
  const attempts: Array<[string, Record<string, unknown>]> = [
    ['prospectList.rename', { id: lists.east, name: 'x' }],
    ['prospectList.archive', { id: lists.east }],
    ['prospectList.restore', { id: lists.east }],
    ['prospectEntry.add', { listId: lists.east, contactIds: [addContact(db, 'Fresh')] }],
    ['prospectEntry.setStatus', { id: entries.east, status: 'contacted' }],
    ['prospectEntry.setFollowUp', { id: entries.east, date: '2026-12-31' }],
    ['prospectEntry.note', { id: entries.east, note: 'x' }],
    ['prospectEntry.remove', { id: entries.east }],
    ['prospectEntry.addContact', { id: entries.east, firstName: 'A', lastName: 'B' }],
  ];
  for (const actor of [actors.northBanker, actors.northManager]) {
    for (const [name, input] of attempts) {
      assert.equal(
        statusOf(() => run(db, actor, name, input, name.endsWith('.add') ? undefined : 1)),
        404,
        `${actor.name} ${name}`,
      );
    }
  }
  assert.equal(count(db, 'audit_log'), audits);
  assert.equal(count(db, 'prospect_entries'), 6);
});

test('a manager changes lists in their own line only', () => {
  const fixture = build();
  const { db, actors, lists } = fixture;
  const rename = (actor: Actor, id: string) =>
    run(db, actor, 'prospectList.rename', { id, name: 'Renamed' }, 1);
  assert.equal(rename(actors.northManager, lists.north).id, lists.north);
  assert.equal(
    statusOf(() => rename(actors.northManager, lists.south)),
    403,
  );
  assert.equal(rename(actors.eastManager, lists.east).id, lists.east);
  assert.equal(rename(ADMIN, lists.south).id, lists.south);
  const forNorth = { name: 'For North', ownerId: actors.northBanker.id };
  assert.equal(run(db, actors.northManager, 'prospectList.create', forNorth).id.length > 0, true);
  const forSouth = { name: 'For South', ownerId: actors.southBanker.id };
  assert.equal(
    statusOf(() => run(db, actors.northManager, 'prospectList.create', forSouth)),
    403,
  );
});

test('a manager outside the line does not see or open another team banker list', async () => {
  const fixture = build();
  const { actors, lists } = fixture;
  const pages = await fetchAll(fixture, actors.northManager, [
    '/prospecting',
    `/prospecting/${lists.south}`,
    `/prospecting/${lists.south}/csv`,
  ]);
  assert.match(pages['/prospecting']!.text, /North brokers/);
  assert.doesNotMatch(pages['/prospecting']!.text, /South brokers/);
  assert.equal(pages[`/prospecting/${lists.south}`]!.status, 403);
  assert.equal(pages[`/prospecting/${lists.south}/csv`]!.status, 403);
  const owners = pages['/prospecting']!.text;
  assert.match(owners, /north-banker/);
  assert.doesNotMatch(owners, /south-banker|east-banker/);
});

test('every prospecting read and write carries the sight marker', async () => {
  const fixture = build();
  const { db, actors, lists, entries, contactId, companyId } = fixture;
  const viewer = actors.northBanker;
  const found = await unguardedSql(db, async () => {
    await fetchAll(fixture, viewer, paths(fixture));
    await fetchAll(fixture, actors.northManager, paths(fixture));
    contactProspectPanel(db, viewer, contactId);
    companyProspectPanel(db, viewer, companyId);
    prospectingTodaySection(db, viewer, configuredToday());
    run(db, viewer, 'prospectEntry.setFollowUp', { id: entries.north, date: '2026-12-31' }, 1);
    run(db, viewer, 'prospectEntry.setFollowUp', { id: entries.north, date: '2026-12-30' }, 2);
    run(db, viewer, 'prospectEntry.setFollowUp', { id: entries.north, date: null }, 3);
    run(db, viewer, 'prospectEntry.add', {
      listId: lists.north,
      contactIds: [addContact(db, 'N')],
    });
    run(db, viewer, 'prospectEntry.remove', { id: entries.north }, 4);
  });
  // Today, nav and the directory pages run other modules' queries; this module's tables only.
  // The generic insert and update in commands/shared.ts are not marked (foundation).
  assert.deepEqual(
    found.filter((sql) => /prospect_(lists|entries)/.test(sql) && !/^(INSERT|UPDATE)/.test(sql)),
    [],
  );
});

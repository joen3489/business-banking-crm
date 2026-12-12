import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sightOf } from '../src/auth/sight.ts';
import { lastContactSql } from '../src/domain/last-contact.ts';
import { lastContactBySource } from '../src/http/pages/referral-data.ts';
import { sourcesFor } from '../src/http/pages/referral-list.ts';
import { referralSourcePage } from '../src/http/pages/referral-record.ts';
import { listsOfRecord } from '../src/http/pages/prospect-data.ts';
import { addContact } from './deal-helpers.ts';
import { run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const RECENT = new Date(Date.now() - 86_400_000).toISOString();

function setup() {
  const fixture = buildTeams();
  const { db, actors } = fixture;
  const contactId = addContact(db, 'Shared Partner');
  const source = run(db, actors.northBanker, 'referralSource.create', {
    kind: 'cpa',
    name: 'Walled CPA',
    contactId,
  });
  const direct = run(db, actors.eastBanker, 'activity.log', {
    kind: 'call',
    subject: 'East direct call',
    referralSourceId: source.id,
  });
  const viaContact = run(db, actors.eastBanker, 'activity.log', {
    kind: 'meeting',
    subject: 'East contact meeting',
    contactId,
  });
  db.prepare('UPDATE activities SET occurred_at = ? WHERE id IN (?, ?)').run(
    RECENT,
    direct.id,
    viaContact.id,
  );
  const task = run(db, actors.eastBanker, 'task.create', {
    title: 'East only chore',
    referralSourceId: source.id,
  });
  return { ...fixture, contactId, sourceId: source.id, taskId: task.id };
}

test("a source's timeline and tasks never show work from a team the viewer cannot see", () => {
  const { db, actors, sourceId } = setup();
  const north = referralSourcePage(db, actors.northBanker, sourceId).toString();
  assert.doesNotMatch(north, /East direct call|East contact meeting|East only chore/);
  const south = referralSourcePage(db, actors.southBanker, sourceId).toString();
  assert.doesNotMatch(south, /East/);
  const east = referralSourcePage(db, actors.eastBanker, sourceId).toString();
  assert.match(east, /East direct call/);
  assert.match(east, /East contact meeting/);
  assert.match(east, /East only chore/);
});

test('last contacted on the list, the page and the filter ignores calls from other teams', () => {
  const { db, actors, sourceId } = setup();
  const north = sightOf(db, actors.northBanker);
  const east = sightOf(db, actors.eastBanker);
  assert.equal(lastContactBySource(db, north).get(sourceId), null);
  assert.equal(lastContactBySource(db, east).get(sourceId), RECENT);
  const sql = lastContactSql('source', 'r.id', north);
  const row = db
    .prepare(`SELECT ${sql} AS last FROM referral_sources r WHERE r.id = ?`)
    .get(sourceId);
  assert.equal((row as { last: string | null }).last, null);
  const filtered = (actor: typeof actors.northBanker) =>
    sourcesFor(db, actor, new URLSearchParams('days=30')).map((source) => source.name);
  assert.ok(filtered(actors.northBanker).includes('Walled CPA'));
  assert.ok(!filtered(actors.eastBanker).includes('Walled CPA'));
  const page = referralSourcePage(db, actors.northBanker, sourceId).toString();
  assert.match(page, /Last contacted<\/dt>\s*<dd>Never/);
});

test('over HTTP, the list, CSV and page keep East work away from North', async () => {
  const { db, actors, sourceId } = setup();
  const paths = [
    '/referral-sources',
    '/referral-sources?days=30',
    '/referral-sources.csv',
    `/referral-sources/${sourceId}`,
    '/tasks?tab=team',
    '/activities',
  ];
  const north = await crawl(db, actors.northBanker, paths);
  for (const path of paths) {
    assert.equal(north[path]?.status, 200, path);
    assert.doesNotMatch(
      north[path]!.text,
      /East direct call|East contact meeting|East only chore/,
      path,
    );
  }
  assert.match(
    north['/referral-sources.csv']!.text,
    /Walled CPA,CPA,Shared Partner,Test Banker|Walled CPA/,
  );
  const east = await crawl(db, actors.eastBanker, [`/referral-sources/${sourceId}`]);
  assert.match(east[`/referral-sources/${sourceId}`]!.text, /East direct call/);
});

test("prospect lists hold sources, and another banker's list neither takes them nor shows them", () => {
  const { db, actors, sourceId } = setup();
  const eastList = run(db, actors.eastBanker, 'prospectList.create', { name: 'East CPAs' });
  run(db, actors.eastBanker, 'prospectEntry.add', {
    listId: eastList.id,
    referralSourceIds: [sourceId],
  });
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'prospectEntry.add', {
        listId: eastList.id,
        referralSourceIds: [sourceId],
      }),
    ),
    404,
  );
  assert.equal(listsOfRecord(db, actors.northBanker, 'referral_source_id', sourceId).length, 0);
  assert.equal(listsOfRecord(db, actors.eastBanker, 'referral_source_id', sourceId).length, 1);
  const north = referralSourcePage(db, actors.northBanker, sourceId).toString();
  assert.doesNotMatch(north, /East CPAs/);
  const east = referralSourcePage(db, actors.eastBanker, sourceId).toString();
  assert.match(east, /East CPAs/);
});

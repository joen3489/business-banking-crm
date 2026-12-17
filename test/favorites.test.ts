import assert from 'node:assert/strict';
import { test } from 'node:test';
import { starredRecords } from '../src/http/favorites.ts';
import { run, statusOf } from './helpers.ts';
import { crawl, buildTeams } from './sight-harness.ts';

test('a star is private to the person who set it, and starring twice keeps one', () => {
  const teams = buildTeams();
  const { db, actors, companyId, deals } = teams;
  run(db, actors.northBanker, 'favorite.add', { recordType: 'company', recordId: companyId });
  run(db, actors.northBanker, 'favorite.add', { recordType: 'company', recordId: companyId });
  run(db, actors.northBanker, 'favorite.add', { recordType: 'deal', recordId: deals.north });
  const mine = starredRecords(db, actors.northBanker);
  assert.deepEqual(
    mine.map((link) => link.title),
    ['North deal', 'Shared Co'],
  );
  assert.deepEqual(starredRecords(db, actors.southBanker), []);
  // An analyst may star too: it changes nothing anyone else sees.
  run(db, actors.northAnalyst, 'favorite.add', { recordType: 'deal', recordId: deals.north });
  assert.equal(starredRecords(db, actors.northAnalyst).length, 1);
  run(db, actors.northBanker, 'favorite.remove', { recordType: 'deal', recordId: deals.north });
  assert.deepEqual(
    starredRecords(db, actors.northBanker).map((link) => link.title),
    ['Shared Co'],
  );
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'favorite.remove', {
        recordType: 'deal',
        recordId: deals.north,
      }),
    ),
    404,
  );
});

test("another team's deal cannot be starred, and a starred deal moved behind a wall disappears", () => {
  const { db, actors, units, deals } = buildTeams();
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'favorite.add', { recordType: 'deal', recordId: deals.east }),
    ),
    404,
  );
  run(db, actors.northBanker, 'favorite.add', { recordType: 'deal', recordId: deals.south });
  assert.equal(starredRecords(db, actors.northBanker).length, 1);
  db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.east, deals.south);
  assert.deepEqual(starredRecords(db, actors.northBanker), []);
});

test('an archived company drops off the starred list', () => {
  const { db, actors, companyId } = buildTeams();
  run(db, actors.northBanker, 'favorite.add', { recordType: 'company', recordId: companyId });
  db.prepare("UPDATE companies SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(
    companyId,
  );
  assert.deepEqual(starredRecords(db, actors.northBanker), []);
});

test('Today and the empty search page list Starred; the star toggles on the record page', async () => {
  const { db, actors, companyId, deals, units } = buildTeams();
  run(db, actors.northBanker, 'favorite.add', { recordType: 'deal', recordId: deals.south });
  run(db, actors.northBanker, 'favorite.add', { recordType: 'company', recordId: companyId });
  const company = `/companies/${companyId}`;
  const before = await crawl(db, actors.northBanker, ['/', '/search', company]);
  assert.match(before['/']!.text, /Starred \(2\)/);
  assert.match(before['/']!.text, /South deal/);
  assert.match(before['/search']!.text, /<h2>Starred<\/h2>/);
  assert.match(before[company]!.text, /★ Starred/);
  const other = await crawl(db, actors.southBanker, ['/', company]);
  assert.doesNotMatch(other['/']!.text, /Starred \(/);
  assert.match(other[company]!.text, /☆ Star/);
  db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.east, deals.south);
  const after = await crawl(db, actors.northBanker, ['/', '/search']);
  assert.match(after['/']!.text, /Starred \(1\)/);
  assert.doesNotMatch(after['/']!.text, /South deal/);
  assert.doesNotMatch(after['/search']!.text, /South deal/);
});

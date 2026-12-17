import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDigest } from '../src/digest/content.ts';
import { unseenNotices } from '../src/http/notices.ts';
import { notifiablePeople } from '../src/http/pages/notify-picker.ts';
import { count, run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

function logNote(teams: ReturnType<typeof buildTeams>, notify: string[]) {
  const { db, actors, deals } = teams;
  return run(db, actors.northBanker, 'activity.log', {
    kind: 'note',
    subject: 'Treasury question',
    body: 'Can you look at their ACH volumes?',
    dealId: deals.north,
    notifyUserIds: notify,
  });
}

test('notifying a colleague on a note puts it in their For you list, and only theirs', () => {
  const teams = buildTeams();
  const { db, actors } = teams;
  const note = logNote(teams, [actors.southBanker.id]);
  const notices = unseenNotices(db, actors.southBanker);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.sender, 'north-banker');
  assert.equal(notices[0]!.recordName, 'North deal');
  assert.equal(notices[0]!.activityId, note.id);
  assert.deepEqual(unseenNotices(db, actors.northManager), []);
  const digest = buildDigest(db, actors.southBanker, '2026-12-09', new Date());
  assert.equal(digest.sections[0]!.title, 'For you');
  assert.match(digest.sections[0]!.items[0]!.text, /north-banker mentioned you on North deal/);
  // Telling the same person again is refused; telling a new one adds one notice.
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'activity.notify', {
        activityId: note.id,
        userIds: [actors.southBanker.id],
      }),
    ),
    409,
  );
  run(db, actors.northBanker, 'activity.notify', {
    activityId: note.id,
    userIds: [actors.northManager.id],
  });
  assert.equal(count(db, 'activity_notices'), 2);
});

test('only people whose sight covers the note are offered or accepted', () => {
  const teams = buildTeams();
  const { db, actors, units } = teams;
  const offered = notifiablePeople(db, actors.northBanker, units.north).map((person) => person.id);
  assert.ok(offered.includes(actors.southBanker.id));
  assert.ok(!offered.includes(actors.eastBanker.id));
  assert.ok(!offered.includes(actors.eastManager.id));
  assert.ok(!offered.includes(actors.northBanker.id), 'the writer is not offered');
  const before = count(db, 'activities');
  assert.equal(
    statusOf(() => logNote(teams, [actors.eastBanker.id])),
    400,
  );
  assert.equal(count(db, 'activities'), before, 'the note is not saved without its notice');
});

test('opening the record clears the notice; a note moved behind a wall leaves the list', async () => {
  const teams = buildTeams();
  const { db, actors, deals, units } = teams;
  logNote(teams, [actors.southBanker.id]);
  const first = await crawl(db, actors.southBanker, ['/']);
  assert.match(first['/']!.text, /For you \(1\)/);
  assert.match(first['/']!.text, /north-banker mentioned you on North deal/);
  await crawl(db, actors.southBanker, [`/deals/${deals.north}`]);
  assert.deepEqual(unseenNotices(db, actors.southBanker), []);
  const after = await crawl(db, actors.southBanker, ['/']);
  assert.doesNotMatch(after['/']!.text, /For you \(/);
  const second = logNote(teams, [actors.southBanker.id]);
  assert.equal(unseenNotices(db, actors.southBanker).length, 1);
  db.prepare('UPDATE activities SET unit_id = ? WHERE id = ?').run(units.east, second.id);
  assert.deepEqual(unseenNotices(db, actors.southBanker), []);
  const hidden = await crawl(db, actors.southBanker, ['/']);
  assert.doesNotMatch(hidden['/']!.text, /Treasury question/);
});

test('the activity page lists who was told and offers the form to writers', async () => {
  const teams = buildTeams();
  const { db, actors } = teams;
  const note = logNote(teams, [actors.southBanker.id]);
  const path = `/activities/${note.id}`;
  const pages = await crawl(db, actors.northBanker, [path]);
  assert.match(pages[path]!.text, /Notify a colleague/);
  assert.match(pages[path]!.text, /south-banker:\s*not opened yet/);
  assert.doesNotMatch(pages[path]!.text, /east-banker/);
});

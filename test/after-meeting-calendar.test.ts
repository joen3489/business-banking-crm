import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BANKER, OTHER_BANKER, run, statusOf } from './helpers.ts';
import {
  addCompanyOf,
  addContact,
  addOpenDeal,
  graphEvent,
  inDays,
  setup,
  syncWith,
} from './calendar-harness.ts';
import { buildTeams, crawl } from './sight-harness.ts';

function known() {
  const env = setup(BANKER);
  const contact = addContact(env.db, 'Pat Owner', 'owner@acme.example');
  const company = addCompanyOf(env.db, 'Acme', contact);
  const deal = addOpenDeal(env.db, company, contact);
  return { env, contact, company, deal };
}

const attendee = { emailAddress: { address: 'owner@acme.example', name: 'Pat Owner' } };

test('notes saved onto an Outlook meeting survive the next time the meeting is moved', async () => {
  const { env } = known();
  const event = graphEvent(inDays(-1), { attendees: [attendee] });
  await syncWith(env, [event]);
  const meeting = env.db.prepare('SELECT id, body FROM activities').get() as {
    id: string;
    body: string;
  };
  run(env.db, BANKER, 'meeting.afterSave', { activityId: meeting.id, notes: 'They will sign.' });
  const noted = env.db.prepare('SELECT body FROM activities').get() as { body: string };
  assert.ok(noted.body.startsWith(meeting.body));
  assert.match(noted.body, /They will sign\./);
  await syncWith(env, [
    { ...event, subject: 'Moved to the branch', lastModifiedDateTime: '2026-12-11T10:00:00Z' },
  ]);
  const after = env.db.prepare('SELECT subject, body FROM activities').get() as {
    subject: string;
    body: string;
  };
  assert.equal(after.subject, 'Moved to the branch');
  assert.match(after.body, /They will sign\./);
  assert.equal(after.body.match(/With: /g)?.length, 1);
});

test('another banker connection cannot reach the meeting, even with a connection of their own', async () => {
  const { env } = known();
  await syncWith(env, [graphEvent(inDays(-1), { attendees: [attendee] })]);
  const meeting = env.db.prepare('SELECT id, body FROM activities').get() as {
    id: string;
    body: string;
  };
  setup(OTHER_BANKER, 'other@cu.example', env.db);
  const input = { activityId: meeting.id, notes: 'Not mine' };
  assert.equal(
    statusOf(() => run(env.db, OTHER_BANKER, 'meeting.afterSave', input)),
    404,
  );
  assert.equal(
    (env.db.prepare('SELECT body FROM activities').get() as { body: string }).body,
    meeting.body,
  );
  const saved = run(env.db, BANKER, 'meeting.afterSave', input);
  assert.equal(
    statusOf(() => run(env.db, OTHER_BANKER, 'meeting.afterUndo', { id: saved.id })),
    404,
  );
});

test('the sheet for another team deal is a 404, and a company sheet names no walled deal', async () => {
  const { db, actors, deals, companyId } = buildTeams();
  const paths = [
    `/meetings/after?deal=${deals.east}`,
    `/meetings/after?deal=${crypto.randomUUID()}`,
    `/meetings/after?company=${companyId}`,
    `/meetings/after?deal=${deals.north}`,
  ];
  const pages = await crawl(db, actors.northBanker, paths);
  assert.equal(pages[paths[0]!]!.status, 404);
  assert.equal(pages[paths[0]!]!.text, pages[paths[1]!]!.text.replace(paths[1]!, paths[0]!));
  assert.equal(pages[paths[2]!]!.status, 200);
  assert.doesNotMatch(pages[paths[2]!]!.text, /East deal/);
  assert.equal(pages[paths[3]!]!.status, 200);
  assert.match(pages[paths[3]!]!.text, /North deal/);
});

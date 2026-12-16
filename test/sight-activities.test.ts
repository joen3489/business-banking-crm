import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { loadSight } from '../src/auth/sight.ts';
import { lastContactSql } from '../src/domain/last-contact.ts';
import { companyPath, contactPath } from '../src/http/paths.ts';
import { activityPage } from '../src/http/pages/activity.ts';
import { activitiesPage } from '../src/http/pages/activity-list.ts';
import { storedMessagePage } from '../src/http/pages/mail-message.ts';
import { timelineCard } from '../src/http/pages/timeline.ts';
import type { TimelineTarget } from '../src/http/pages/timeline.ts';
import { syncConnection } from '../src/mail/sync-runner.ts';
import { addContact } from './deal-helpers.ts';
import { FakeGraph, connectMailbox, deltaPage, graphMessage } from './fake-graph.ts';
import { count, run, statusOf } from './helpers.ts';
import { addMember, buildTeams, crawl, steadyLogClock } from './sight-harness.ts';
import type { TeamsFixture } from './sight-harness.ts';

const DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders';
const SHARED_MESSAGE = '<shared-thread@mail.test>';

/** Pages with the per-session CSRF token blanked, so two sign-ins compare equal. */
function stable(pages: Record<string, { status: number; text: string }>) {
  const counted = /(suggest-[A-Za-z]+)-\d+/g;
  const blank = (text: string) =>
    text
      .replace(/name="(_csrf|idempotencyKey)" value="[0-9a-f-]+"/g, 'name="$1"')
      .replace(counted, '$1');
  return Object.entries(pages).map(([path, page]) => [
    path,
    page.status,
    steadyLogClock(blank(page.text)),
  ]);
}

const timelineOf = (db: DatabaseSync, actor: Actor, target: TimelineTarget) =>
  timelineCard(db, target, { actor }).toString();

function logNote(db: DatabaseSync, actor: Actor, subject: string, links: Record<string, string>) {
  return run(db, actor, 'activity.log', { kind: 'note', subject, ...links }).id;
}

test('a company timeline shows only the notes the viewer can see', () => {
  const { db, actors, deals, companyId } = buildTeams();
  logNote(db, actors.northBanker, 'North note', { companyId });
  logNote(db, actors.eastBanker, 'East note', { companyId });
  logNote(db, actors.eastBanker, 'East deal note', { companyId, dealId: deals.east });
  const north = timelineOf(db, actors.northBanker, { companyId });
  assert.match(north, /North note/);
  assert.doesNotMatch(north, /East note|East deal/);
  const south = timelineOf(db, actors.southBanker, { companyId });
  assert.match(south, /North note/);
  assert.doesNotMatch(south, /East/);
  const east = timelineOf(db, actors.eastBanker, { companyId });
  assert.match(east, /East note/);
  assert.match(east, /East deal/);
  assert.doesNotMatch(east, /North note/);
});

test("the activity list and an activity page answer for the viewer's own teams only", () => {
  const { db, actors, companyId } = buildTeams();
  const eastNote = logNote(db, actors.eastBanker, 'East only note', { companyId });
  const northNote = logNote(db, actors.northBanker, 'North only note', { companyId });
  const url = new URL('http://local/activities');
  const northList = activitiesPage(db, actors.northBanker, url).toString();
  assert.match(northList, /North only note/);
  assert.doesNotMatch(northList, /East only note/);
  assert.equal(
    statusOf(() => activityPage(db, actors.northBanker, eastNote)),
    404,
  );
  assert.equal(
    statusOf(() => activityPage(db, actors.northManager, eastNote)),
    404,
  );
  assert.equal(
    statusOf(() => activityPage(db, actors.eastBanker, northNote)),
    404,
  );
  assert.equal(
    statusOf(() => activityPage(db, actors.southBanker, northNote)),
    0,
  );
});

test('last contact ignores calls the viewer cannot see', () => {
  const { db, actors, companyId } = buildTeams();
  run(db, actors.eastBanker, 'activity.log', { kind: 'call', subject: 'East call', companyId });
  const lastFor = (actor: Actor) => {
    const sight = loadSight(db, actor);
    const sql = `SELECT ${lastContactSql('company', 'c.id', sight)} AS last FROM companies c WHERE c.id = ?`;
    return (db.prepare(sql).get(companyId) as { last: string | null }).last;
  };
  assert.equal(lastFor(actors.northBanker), null);
  assert.notEqual(lastFor(actors.eastBanker), null);
});

test('a hidden deal never appears as a link chip, and its link cannot be removed by outsiders', () => {
  const { db, actors, deals, companyId } = buildTeams();
  const note = logNote(db, actors.northBanker, 'Shared thread', { companyId, dealId: deals.north });
  // A second link to an East deal on a note North can see (as a shared mailbox email would have).
  db.prepare(
    `INSERT INTO activity_links (id, activity_id, deal_id, link_source, created_by, created_at)
     VALUES ('link-east', ?, ?, 'participant', 'test', '2026-12-09T00:00:00.000Z')`,
  ).run(note, deals.east);
  const page = activityPage(db, actors.northBanker, note).toString();
  assert.doesNotMatch(page, /East deal/);
  const timeline = timelineOf(db, actors.northBanker, { companyId });
  assert.match(timeline, /Shared thread/);
  assert.doesNotMatch(timeline, /East deal/);
  const unlink = () =>
    run(db, actors.northBanker, 'activity.unlink', { id: note, linkId: 'link-east' });
  assert.equal(statusOf(unlink), 404);
  assert.equal(count(db, 'activity_links'), 3);
  assert.match(timeline, /North deal/);
});

type MailEnv = TeamsFixture & {
  contact: string;
  sync: (actor: Actor, mailbox: string) => Promise<void>;
};

/** A contact who is on the East deal only; each banker's mailbox holds the same message. */
function mailEnv(): MailEnv {
  const fixture = buildTeams();
  const contact = run(fixture.db, fixture.actors.eastBanker, 'contact.create', {
    firstName: 'Pat',
    lastName: 'Owner',
    email: 'owner@acme.example',
  }).id;
  fixture.db
    .prepare('UPDATE deals SET primary_contact_id = ? WHERE id = ?')
    .run(contact, fixture.deals.east);
  const sync = async (actor: Actor, mailbox: string) => {
    const graph = new FakeGraph();
    const { connectionId, deps } = connectMailbox(fixture.db, actor, graph, mailbox);
    const message = graphMessage({ internetMessageId: SHARED_MESSAGE, subject: 'Line of credit' });
    graph.on('mailFolders/inbox', () => deltaPage([message], { delta: `${DELTA}/inbox/d1` }));
    graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
    assert.equal(await syncConnection(fixture.db, connectionId, deps), 'synced');
  };
  return { ...fixture, contact, sync };
}

test('mail never auto-links to a deal the mailbox owner cannot see', async () => {
  const env = await mailEnv();
  await env.sync(env.actors.northBanker, 'north@cu.example');
  const links = env.db.prepare('SELECT contact_id, deal_id FROM activity_links').all() as {
    contact_id: string | null;
    deal_id: string | null;
  }[];
  assert.equal(links.length, 1);
  assert.equal(links[0]!.contact_id, env.contact);
  const row = env.db.prepare('SELECT unit_id FROM activities').get() as { unit_id: string };
  assert.equal(row.unit_id, env.units.north);
});

test('the mailbox owner of the deal gets the deal link and the activity lands in their team', async () => {
  const env = await mailEnv();
  await env.sync(env.actors.eastBanker, 'east@cu.example');
  const link = env.db.prepare('SELECT deal_id FROM activity_links WHERE deal_id IS NOT NULL').get();
  assert.deepEqual({ ...(link as object) }, { deal_id: env.deals.east });
  const row = env.db.prepare('SELECT unit_id FROM activities').get() as { unit_id: string };
  assert.equal(row.unit_id, env.units.east);
});

test("an email seen in two walled mailboxes is on both timelines and neither sees the other's notes", async () => {
  const env = await mailEnv();
  const { db, actors, contact } = env;
  await env.sync(actors.eastBanker, 'east@cu.example');
  await env.sync(actors.northBanker, 'north@cu.example');
  assert.equal(count(db, 'mail_messages'), 1);
  const noteFor = (actor: Actor, subject: string) =>
    logNote(db, actor, subject, { contactId: contact });
  noteFor(actors.northBanker, 'North private note');
  noteFor(actors.eastBanker, 'East private note');
  const north = timelineOf(db, actors.northBanker, { contactId: contact });
  const east = timelineOf(db, actors.eastBanker, { contactId: contact });
  for (const page of [north, east]) {
    assert.match(page, /Line of credit/);
  }
  assert.match(north, /North private note/);
  assert.doesNotMatch(north, /East private note|East deal/);
  assert.match(east, /East private note/);
  assert.doesNotMatch(east, /North private note/);
  // A same-team colleague of the East banker sees neither mailbox's mail nor a stored message.
  const southBanker = actors.southBanker;
  assert.doesNotMatch(timelineOf(db, southBanker, { contactId: contact }), /East private note/);
});

test("another banker's stored message is refused, in the same team or not", async () => {
  const env = await mailEnv();
  const { db, actors } = env;
  await env.sync(actors.eastBanker, 'east@cu.example');
  await env.sync(actors.northBanker, 'north@cu.example');
  const activity = (
    db.prepare('SELECT id FROM activities WHERE mail_message_id IS NOT NULL').get() as {
      id: string;
    }
  ).id;
  const colleague = addMember(db, 'north-colleague', 'banker', env.units.north);
  const open = (actor: Actor) => statusOf(() => storedMessagePage(db, actor, activity));
  assert.equal(open(actors.eastBanker), 0);
  assert.equal(open(actors.northBanker), 0);
  assert.equal(open(colleague), 404);
  assert.equal(open(actors.northManager), 404);
  assert.equal(open(actors.eastManager), 404);
  assert.equal(open(actors.southBanker), 404);
  const admin: Actor = { id: 'test-admin', name: 'Admin', role: 'admin' };
  assert.equal(open(admin), 0);
});

test("the East banker's work never changes what North sees on activity pages", async () => {
  const { db, actors, companyId } = buildTeams();
  const contact = addContact(db, 'Shared Person');
  const paths = ['/activities', companyPath(companyId), contactPath(contact)];
  const before = await crawl(db, actors.northBanker, paths);
  logNote(db, actors.eastBanker, 'East brand new note', { companyId, contactId: contact });
  run(db, actors.eastBanker, 'activity.log', { kind: 'call', subject: 'East call', companyId });
  const after = await crawl(db, actors.northBanker, paths);
  assert.deepEqual(stable(after), stable(before));
  // Positive control: a South banker's note reaches North.
  logNote(db, actors.southBanker, 'South visible note', { companyId });
  const moved = await crawl(db, actors.northBanker, paths);
  assert.notDeepEqual(stable(moved), stable(before));
  assert.match(moved['/activities']!.text, /South visible note/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outlookScopes } from '../src/mail/consent.ts';
import { syncConnection } from '../src/mail/sync-runner.ts';
import { BANKER, OTHER_BANKER, count, run, statusOf } from './helpers.ts';
import {
  addCompanyOf,
  addContact,
  addOpenDeal,
  graphEvent,
  inDays,
  setup,
  skips,
  syncWith,
} from './calendar-harness.ts';

const attendee = (address: string, name = 'Guest') => ({ emailAddress: { address, name } });

function known() {
  const env = setup(BANKER);
  const contact = addContact(env.db, 'Pat Owner', 'owner@acme.example');
  const company = addCompanyOf(env.db, 'Acme', contact);
  const deal = addOpenDeal(env.db, company, contact);
  return { env, contact, company, deal };
}

function activities(db: ReturnType<typeof setup>['db']) {
  return db.prepare('SELECT * FROM activities').all() as Record<string, string | number | null>[];
}

test('a meeting with one known contact becomes a meeting activity linked like mail', async () => {
  const { env, contact, company, deal } = known();
  const event = graphEvent(inDays(2), {
    location: { displayName: 'https://teams.example/join/abc' },
    attendees: [attendee('Owner@Acme.example', 'Pat Owner'), attendee('banker@cu.example')],
  });
  assert.equal(await syncWith(env, [event]), 'synced');
  const [meeting] = activities(env.db);
  assert.equal(meeting?.kind, 'meeting');
  assert.equal(meeting?.origin, 'outlook');
  assert.equal(meeting?.subject, 'Credit line review');
  assert.equal(meeting?.duration_minutes, 60);
  assert.equal(meeting?.body, 'With: Pat Owner');
  const links = env.db
    .prepare('SELECT contact_id, company_id, deal_id FROM activity_links WHERE activity_id = ?')
    .all(String(meeting?.id)) as Record<string, string | null>[];
  assert.ok(links.some((link) => link.contact_id === contact));
  assert.ok(links.some((link) => link.company_id === company));
  assert.ok(links.some((link) => link.deal_id === deal));
  const row = env.db.prepare('SELECT * FROM calendar_events').get() as Record<string, unknown>;
  assert.equal(String(row.graph_event_id).length, 64);
  assert.notEqual(row.graph_event_id, event.id);
  const request = decodeURIComponent(
    env.graph.mailRequests.find((url) => url.includes('calendarView'))!,
  );
  assert.doesNotMatch(request, /body|onlineMeeting/);
  assert.match(request, /\$select=id,iCalUId/);
  assert.ok(env.db.prepare('SELECT calendar_synced_at FROM mail_connections').get());
});

test('the sync reads 30 days back to 60 days ahead and asks for UTC', async () => {
  const { env } = known();
  await syncWith(env, []);
  const calls = env.graph.requests.filter((call) => call.url.includes('calendarView'));
  const url = new URL(calls[0]!.url);
  const start = Date.parse(url.searchParams.get('startDateTime')!);
  const end = Date.parse(url.searchParams.get('endDateTime')!);
  assert.ok(Math.abs(Date.now() - start - 30 * 86_400_000) < 60_000);
  assert.ok(Math.abs(end - Date.now() - 60 * 86_400_000) < 60_000);
  assert.match(calls[0]!.headers.Prefer ?? '', /outlook\.timezone="UTC"/);
  assert.match(env.graph.idp.lastRefreshScope, /^Calendars\.Read/);
});

test('private, confidential, CRM private, sensitive, excluded, internal and unknown are skipped and counted', async () => {
  const { env } = known();
  run(env.db, BANKER, 'mailExclusion.add', { value: 'blocked.example' });
  const events = [
    graphEvent(inDays(1), { sensitivity: 'private' }),
    graphEvent(inDays(1), { sensitivity: 'confidential' }),
    graphEvent(inDays(2), { categories: ['CRM Private'] }),
    graphEvent(inDays(3), { subject: 'Wire: routing number 021000021' }),
    graphEvent(inDays(3), { location: { displayName: 'Account number 1234 5678 9012' } }),
    graphEvent(inDays(4), {
      attendees: [attendee('x@blocked.example'), attendee('owner@acme.example')],
    }),
    graphEvent(inDays(5), { attendees: [attendee('colleague@cu.example')] }),
    graphEvent(inDays(6), { attendees: [attendee('stranger@nowhere.example')] }),
  ];
  await syncWith(env, events);
  assert.equal(count(env.db, 'calendar_events'), 0);
  assert.equal(activities(env.db).length, 0);
  const expected = {
    event_private: 2,
    event_crm_private: 1,
    event_sensitive: 2,
    event_excluded: 1,
    event_internal: 1,
    event_no_contact: 1,
  };
  assert.deepEqual(skips(env.db), expected);
  await syncWith(env, events);
  assert.deepEqual(skips(env.db), expected);
  const stored = JSON.stringify(env.db.prepare('SELECT * FROM mail_skip_counts').all());
  assert.doesNotMatch(stored, /routing|stranger|Credit line/);
});

test('an address on two contacts never matches', async () => {
  const { env } = known();
  addContact(env.db, 'Pat Twin', 'owner@acme.example');
  await syncWith(env, [graphEvent(inDays(1))]);
  assert.equal(activities(env.db).length, 0);
  assert.deepEqual(skips(env.db), { event_no_contact: 1 });
});

test('a moved meeting updates its activity; re-syncing the same read changes nothing', async () => {
  const { env } = known();
  const event = graphEvent(inDays(2));
  await syncWith(env, [event]);
  await syncWith(env, [event]);
  assert.equal(activities(env.db).length, 1);
  assert.equal(env.db.prepare('SELECT version FROM activities').get()?.version, 1);
  const later = inDays(3, 17);
  const moved = graphEvent(later, {
    id: event.id,
    iCalUId: event.iCalUId,
    subject: 'Credit line review (moved)',
    lastModifiedDateTime: '2026-12-09T09:00:00Z',
  });
  await syncWith(env, [moved]);
  const [meeting] = activities(env.db);
  assert.equal(activities(env.db).length, 1);
  assert.equal(meeting?.subject, 'Credit line review (moved)');
  assert.equal(meeting?.occurred_at, later.toISOString().replace('.000Z', 'Z'));
  const row = env.db.prepare('SELECT start_at, version FROM calendar_events').get();
  assert.equal(row?.start_at, meeting?.occurred_at);
  assert.equal(row?.version, 2);
});

test('a cancelled meeting is marked, not deleted; a deleted one is treated as cancelled', async () => {
  const { env } = known();
  const first = graphEvent(inDays(2));
  const second = graphEvent(inDays(3), { subject: 'Second' });
  await syncWith(env, [first, second]);
  await syncWith(env, [{ ...first, isCancelled: true }]);
  const rows = env.db.prepare('SELECT cancelled FROM calendar_events ORDER BY start_at').all() as {
    cancelled: number;
  }[];
  assert.deepEqual(
    rows.map((row) => row.cancelled),
    [1, 1],
  );
  assert.equal(activities(env.db).length, 2);
  await syncWith(env, [
    { ...first, isCancelled: false, lastModifiedDateTime: '2026-12-09T10:00:00Z' },
  ]);
  const restored = env.db.prepare('SELECT cancelled FROM calendar_events ORDER BY start_at').all();
  assert.deepEqual(
    restored.map((row) => row.cancelled),
    [0, 1],
  );
});

test('a meeting that becomes private after it was logged is hidden', async () => {
  const { env } = known();
  const event = graphEvent(inDays(2));
  await syncWith(env, [event]);
  await syncWith(env, [{ ...event, sensitivity: 'private' }]);
  assert.ok(activities(env.db)[0]?.hidden_at);
  assert.deepEqual(skips(env.db), { event_private: 1 });
});

test('without the scope the calendar is skipped, mail keeps syncing and the page says reconnect', async () => {
  const { env } = known();
  env.graph.idp.refuseScope = 'Calendars.Read';
  assert.equal(await syncWith(env, []), 'synced');
  const row = env.db.prepare('SELECT * FROM mail_connections').get() as Record<string, string>;
  assert.equal(row.status, 'active');
  assert.ok(row.calendar_denied_at);
  assert.equal(row.calendar_error, 'Reconnect Outlook to turn on calendar');
  assert.equal(await syncWith(env, [graphEvent(inDays(1))]), 'synced');
  assert.ok(env.graph.requests.every((call) => !call.url.includes('calendarView')));
  assert.equal(count(env.db, 'calendar_events'), 0);
});

test('a calendar that is not turned on is never read', async () => {
  const { env } = known();
  env.deps.calendar = false;
  await syncWith(env, [graphEvent(inDays(1))]);
  assert.ok(env.graph.requests.every((call) => !call.url.includes('calendarView')));
  assert.equal(count(env.db, 'calendar_events'), 0);
});

test('a Graph 403 on the calendar is noted as a denied permission, not a failure', async () => {
  const { env } = known();
  env.graph.on('mailFolders/inbox', () =>
    Response.json({
      value: [],
      '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/d',
    }),
  );
  env.graph.on('mailFolders/sentitems', () =>
    Response.json({
      value: [],
      '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/sentitems/d',
    }),
  );
  env.graph.on('/me/calendarView', () => Response.json({ error: {} }, { status: 403 }));
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'synced');
  const row = env.db.prepare('SELECT * FROM mail_connections').get() as Record<string, unknown>;
  assert.ok(row.calendar_denied_at);
  assert.equal(row.failure_count, 0);
});

test('calendar commands refuse every actor but mail sync, and another banker has no calendar rows', async () => {
  const { env } = known();
  const input = {
    connectionId: env.id,
    windowStart: '2026-11-01T00:00:00Z',
    windowEnd: '2027-02-01T00:00:00Z',
    events: [],
    staffDomains: [],
  };
  for (const actor of [BANKER, OTHER_BANKER]) {
    assert.equal(
      statusOf(() => run(env.db, actor, 'calendar.storeEvents', input)),
      403,
    );
    const problem = { connectionId: env.id, denied: true, message: 'x' };
    assert.equal(
      statusOf(() => run(env.db, actor, 'calendar.noteProblem', problem)),
      403,
    );
  }
});

test('consent asks for Calendars.Read only when CRM_MS_CALENDAR=1', () => {
  const base = 'openid profile offline_access User.Read Mail.Read';
  assert.equal(outlookScopes({}), base);
  assert.equal(outlookScopes({ CRM_MS_CALENDAR: '1' }), `${base} Calendars.Read`);
  assert.equal(
    outlookScopes({ CRM_MS_FILES: '1', CRM_MS_CALENDAR: '1' }),
    `${base} Files.ReadWrite Calendars.Read`,
  );
});

import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, addContact, pipelineId } from './deal-helpers.ts';
import { ANALYST, BANKER, freshDatabase, run, statusOf } from './helpers.ts';

type Harness = { db: DatabaseSync; server: Server; base: string };

async function start(): Promise<Harness> {
  const db = freshDatabase();
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function client(harness: Harness, actor: Actor) {
  const token = createSession(harness.db, actor.id);
  const csrf = findSession(harness.db, token)?.csrfToken ?? '';
  const headers = { cookie: `crm_session=${token}` };
  return {
    get: (path: string) => fetch(`${harness.base}${path}`, { headers, redirect: 'manual' }),
    post: (path: string, fields: [string, string][]) =>
      fetch(`${harness.base}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...headers,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        },
        body: new URLSearchParams([
          ['_csrf', csrf],
          ['idempotencyKey', crypto.randomUUID()],
          ...fields,
        ]),
      }),
  };
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function setStamp(db: DatabaseSync, activityId: string, stamp: string): void {
  db.prepare('UPDATE activities SET occurred_at = ? WHERE id = ?').run(stamp, activityId);
}

function logCall(db: DatabaseSync, links: Record<string, string>, subject: string, daysBack = 1) {
  const { id } = run(db, BANKER, 'activity.log', { kind: 'call', subject, ...links });
  setStamp(db, id, daysAgo(daysBack));
  return id;
}

test('an activity can link to a referral source and shows on its timeline with log forms', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const source = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Lee CPA' });
    logCall(db, { referralSourceId: source.id }, 'Lunch with Lee');
    const web = client(harness, BANKER);
    const page = await (await web.get(`/referral-sources/${source.id}`)).text();
    assert.match(page, /Lunch with Lee/);
    assert.match(page, /id="timeline"/);
    assert.match(page, /action="\/activities\/log\/call"/);
    assert.match(page, new RegExp(`name="referralSourceId" value="${source.id}"`));
    const logged = await web.post('/activities/log/meeting', [
      ['referralSourceId', source.id],
      ['subject', 'Coffee'],
    ]);
    assert.equal(logged.status, 303);
    assert.equal(
      logged.headers.get('location'),
      `/referral-sources/${source.id}?saved=log#timeline`,
    );
    const after = await (await web.get(`/referral-sources/${source.id}?saved=log`)).text();
    assert.match(after, /Coffee/);
    assert.match(after, /Saved\./);
    const analyst = await (
      await client(harness, ANALYST).get(`/referral-sources/${source.id}`)
    ).text();
    assert.match(analyst, /Lunch with Lee/);
    assert.doesNotMatch(analyst, /Log a call/);
    assert.equal(
      statusOf(() =>
        run(db, BANKER, 'activity.log', {
          kind: 'note',
          subject: 'x',
          referralSourceId: crypto.randomUUID(),
        }),
      ),
      404,
    );
  } finally {
    harness.server.close();
  }
});

test("a source linked to a contact or company also shows that record's activity, labelled", async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const contactId = addContact(db, 'Lee Partner');
    const companyId = addCompany(db, 'Lee and Co Accountants');
    const viaContact = run(db, BANKER, 'referralSource.create', { kind: 'cpa', contactId });
    const viaCompany = run(db, BANKER, 'referralSource.create', { kind: 'cpa', companyId });
    const stranger = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Unlinked' });
    logCall(db, { contactId }, 'Call to Lee at the contact');
    logCall(db, { companyId }, 'Call to the firm');
    const web = client(harness, BANKER);
    const contactPage = await (await web.get(`/referral-sources/${viaContact.id}`)).text();
    assert.match(contactPage, /Call to Lee at the contact/);
    assert.match(contactPage, /via <a href="\/contacts\/[^"]+">Lee Partner<\/a>/);
    assert.doesNotMatch(contactPage, /Call to the firm/);
    const companyPage = await (await web.get(`/referral-sources/${viaCompany.id}`)).text();
    assert.match(companyPage, /Call to the firm/);
    assert.match(companyPage, /via <a href="\/companies\/[^"]+">Lee and Co Accountants<\/a>/);
    const strangerPage = await (await web.get(`/referral-sources/${stranger.id}`)).text();
    assert.doesNotMatch(strangerPage, /Call to/);
  } finally {
    harness.server.close();
  }
});

test('the source page lists open tasks, adds a task, and holds the referral thank-you task', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const source = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Kim CPA' });
    const deal = run(db, BANKER, 'deal.create', {
      companyId: addCompany(db, 'Referred Bakery'),
      pipelineId: pipelineId(db),
      product: 'term_loan',
      name: 'Referred deal',
      requestedAmountCents: 100_000,
    });
    run(db, BANKER, 'deal.setReferral', { id: deal.id, referralSourceId: source.id }, 1);
    const web = client(harness, BANKER);
    const page = await (await web.get(`/referral-sources/${source.id}`)).text();
    assert.match(page, /Open tasks/);
    assert.match(page, /Thank Kim CPA for referring Referred Bakery/);
    assert.match(page, new RegExp(`name="referralSourceId" value="${source.id}"`));
    const added = await web.post('/tasks', [
      ['referralSourceId', source.id],
      ['title', 'Send holiday card'],
      ['dueOn', '2027-01-05'],
      ['type', 'follow_up'],
      ['returnTo', `/referral-sources/${source.id}?saved=task#tasks`],
    ]);
    assert.equal(added.status, 303);
    const after = await (await web.get(`/referral-sources/${source.id}?saved=task`)).text();
    assert.match(after, /Send holiday card/);
    assert.match(after, /Task added\./);
    const tasks = await (await web.get('/tasks?tab=team')).text();
    assert.match(tasks, /href="\/referral-sources\/[^"]+">Referral source: Kim CPA</);
    const row = db
      .prepare("SELECT referral_source_id FROM tasks WHERE title = 'Send holiday card'")
      .get() as { referral_source_id: string };
    assert.equal(row.referral_source_id, source.id);
  } finally {
    harness.server.close();
  }
});

test('a deal won with an outside source opens the thank-you task linked to that source', () => {
  const harness = freshDatabase();
  const source = run(harness, BANKER, 'referralSource.create', {
    kind: 'attorney',
    name: 'Ann Law',
  });
  const deal = run(harness, BANKER, 'deal.create', {
    companyId: addCompany(harness, 'Won Bakery'),
    pipelineId: pipelineId(harness),
    product: 'term_loan',
    name: 'Won deal',
    requestedAmountCents: 100_000,
    referralSourceId: source.id,
  });
  run(harness, BANKER, 'deal.win', { id: deal.id, closedAmountCents: 100_000 }, 1);
  const task = harness
    .prepare("SELECT referral_source_id FROM tasks WHERE type = 'referral_thanks'")
    .get() as { referral_source_id: string };
  assert.equal(task.referral_source_id, source.id);
});

test('the list shows last contacted, filters Not contacted in 30, 60 or 90 days, sorts and exports it', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const recent = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Recent CPA' });
    const stale = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Stale CPA' });
    const never = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Never CPA' });
    const companyId = addCompany(db, 'Broker Firm');
    const viaCompany = run(db, BANKER, 'referralSource.create', {
      kind: 'broker',
      name: 'Firm Broker',
      companyId,
    });
    logCall(db, { referralSourceId: recent.id }, 'Recent call', 3);
    logCall(db, { referralSourceId: stale.id }, 'Old call', 45);
    logCall(db, { companyId }, 'Firm call', 100);
    const note = run(db, BANKER, 'activity.log', {
      kind: 'note',
      subject: 'Just a note',
      referralSourceId: never.id,
    });
    setStamp(db, note.id, daysAgo(1));
    const web = client(harness, BANKER);
    const names = (text: string) =>
      ['Recent CPA', 'Stale CPA', 'Never CPA', 'Firm Broker'].filter((name) => text.includes(name));
    const all = await (await web.get('/referral-sources')).text();
    assert.match(all, /Last contacted/);
    assert.match(all, /Never/);
    assert.equal(names(all).length, 4);
    const d30 = await (await web.get('/referral-sources?days=30')).text();
    assert.deepEqual(names(d30).sort(), ['Firm Broker', 'Never CPA', 'Stale CPA']);
    const d60 = await (await web.get('/referral-sources?days=60')).text();
    assert.deepEqual(names(d60).sort(), ['Firm Broker', 'Never CPA']);
    const d90 = await (await web.get('/referral-sources?days=90')).text();
    assert.deepEqual(names(d90).sort(), ['Firm Broker', 'Never CPA']);
    const oldest = await (await web.get('/referral-sources?sort=last')).text();
    assert.ok(oldest.indexOf('Never CPA') < oldest.indexOf('Firm Broker'));
    assert.ok(oldest.indexOf('Firm Broker') < oldest.indexOf('Stale CPA'));
    assert.ok(oldest.indexOf('Stale CPA') < oldest.indexOf('Recent CPA'));
    const newest = await (await web.get('/referral-sources?sort=recent')).text();
    assert.ok(newest.indexOf('Recent CPA') < newest.indexOf('Stale CPA'));
    const csv = await (await web.get('/referral-sources.csv?days=30&sort=last')).text();
    assert.match(csv, /Active,Last contacted,Deals referred/);
    const stamp = new Date(daysAgo(45));
    assert.match(csv, new RegExp(`Stale CPA,CPA,,Test Banker,Yes,${stamp.getUTCFullYear()}-`));
    assert.doesNotMatch(csv, /Recent CPA/);
    const page = await (await web.get(`/referral-sources/${viaCompany.id}`)).text();
    assert.match(page, /Last contacted/);
  } finally {
    harness.server.close();
  }
});

test('a prospect list holds referral sources, shown with their kind', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const list = run(db, BANKER, 'prospectList.create', { name: 'CPAs to see this quarter' });
    const cpa = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Pine CPA' });
    const lawyer = run(db, BANKER, 'referralSource.create', { kind: 'attorney', name: 'Oak Law' });
    const web = client(harness, BANKER);
    const sources = await (await web.get('/referral-sources')).text();
    assert.match(sources, /Add to prospect list/);
    assert.match(sources, new RegExp(`name="referralSourceId" value="${cpa.id}"`));
    const bulk = await web.post('/prospecting/add', [
      ['listId', list.id],
      ['referralSourceId', cpa.id],
    ]);
    assert.equal(bulk.headers.get('location'), `/prospecting/${list.id}?saved=listed`);
    const record = await (await web.get(`/referral-sources/${lawyer.id}`)).text();
    assert.match(record, /Add to a prospect list/);
    const fromRecord = await web.post('/prospecting/add', [
      ['listId', list.id],
      ['referralSourceId', lawyer.id],
      ['returnTo', `/referral-sources/${lawyer.id}`],
    ]);
    assert.equal(fromRecord.headers.get('location'), `/referral-sources/${lawyer.id}?saved=listed`);
    const after = await (await web.get(`/referral-sources/${lawyer.id}?saved=listed`)).text();
    assert.match(after, /Added to the list\./);
    assert.match(after, /CPAs to see this quarter/);
    logCall(db, { referralSourceId: cpa.id }, 'Called Pine', 5);
    const listPage = await (await web.get(`/prospecting/${list.id}`)).text();
    assert.match(listPage, /Pine CPA/);
    assert.match(listPage, /Referral source\s*<span class="sub">CPA<\/span>/);
    assert.match(listPage, /href="\/referral-sources\/[^"]+"/);
    assert.doesNotMatch(listPage, /No contact yet/);
    const csv = await (await web.get(`/prospecting/${list.id}/csv`)).text();
    assert.match(csv, /Pine CPA,Referral source,New/);
    const stale = await (await web.get(`/prospecting/${list.id}?days=30`)).text();
    assert.match(stale, /Oak Law/);
    assert.doesNotMatch(stale, /Pine CPA/);
  } finally {
    harness.server.close();
  }
});

test('a source cannot be added twice or while inactive, and its follow-up task links to it', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const web = client(harness, BANKER);
    const list = run(db, BANKER, 'prospectList.create', { name: 'CPAs' });
    const cpa = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Pine CPA' });
    const lawyer = run(db, BANKER, 'referralSource.create', { kind: 'attorney', name: 'Oak Law' });
    run(db, BANKER, 'prospectEntry.add', { listId: list.id, referralSourceIds: [cpa.id] });

    assert.equal(
      statusOf(() =>
        run(db, BANKER, 'prospectEntry.add', { listId: list.id, referralSourceIds: [cpa.id] }),
      ),
      409,
    );
    run(db, BANKER, 'referralSource.deactivate', { id: lawyer.id }, 1);
    const other = run(db, BANKER, 'prospectList.create', { name: 'Second list' });
    assert.equal(
      statusOf(() =>
        run(db, BANKER, 'prospectEntry.add', { listId: other.id, referralSourceIds: [lawyer.id] }),
      ),
      409,
    );
    const entry = db
      .prepare('SELECT id, version FROM prospect_entries WHERE referral_source_id = ?')
      .get(cpa.id) as { id: string; version: number };
    run(
      db,
      BANKER,
      'prospectEntry.setFollowUp',
      { id: entry.id, date: '2027-02-01' },
      entry.version,
    );
    const followUp = db
      .prepare(
        "SELECT title, referral_source_id FROM tasks WHERE title LIKE 'Follow up: Pine CPA%'",
      )
      .get() as { title: string; referral_source_id: string };
    assert.equal(followUp.referral_source_id, cpa.id);
    const panel = await (await web.get(`/referral-sources/${cpa.id}`)).text();
    assert.match(panel, /Follow up: Pine CPA/);
  } finally {
    harness.server.close();
  }
});

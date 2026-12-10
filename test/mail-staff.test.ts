import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { syncNotice } from '../src/http/pages/mail-sync.ts';
import { syncAllDue, syncConnection } from '../src/mail/sync-runner.ts';
import {
  FakeGraph,
  MAIL_ACTOR,
  MAIL_KEY,
  STAFF_DOMAINS,
  connectMailbox,
  deltaPage,
  graphMessage,
} from './fake-graph.ts';
import { addCompany } from './deal-helpers.ts';
import { ENTRA } from './fake-idp.ts';
import { makeDeal } from './vendor-helpers.ts';
import {
  ADMIN,
  ANALYST,
  BANKER,
  MANAGER,
  OTHER_BANKER,
  count,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';

const DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders';

type Env = { db: DatabaseSync; contact: string; activity: string; linkId: string };

async function loggedEmail(): Promise<Env & { graph: FakeGraph; connectionId: string }> {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const { connectionId, deps } = connectMailbox(db, BANKER, graph);
  const contact = run(db, BANKER, 'contact.create', {
    firstName: 'Pat',
    lastName: 'Owner',
    email: 'owner@acme.example',
  }).id;
  graph.on('mailFolders/inbox', () =>
    deltaPage([graphMessage({ subject: 'Line of credit' })], { delta: `${DELTA}/inbox/d1` }),
  );
  graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
  assert.equal(await syncConnection(db, connectionId, deps), 'synced');
  const activity = (db.prepare('SELECT id FROM activities').get() as { id: string }).id;
  const link = db.prepare('SELECT id FROM activity_links WHERE contact_id = ?').get(contact) as {
    id: string;
  };
  return { db, graph, connectionId, contact, activity, linkId: link.id };
}

const unlink = (env: Env, actor: Actor) => () =>
  run(env.db, actor, 'mail.unlinkMessage', { id: env.activity, linkId: env.linkId });

test('mail.unlinkMessage refuses another banker and analysts, and keeps the message', async () => {
  const env = await loggedEmail();
  assert.equal(statusOf(unlink(env, OTHER_BANKER)), 403);
  assert.equal(statusOf(unlink(env, ANALYST)), 403);
  assert.equal(count(env.db, 'activity_links'), 1);
  assert.equal(count(env.db, 'activities'), 1);
});

test('the mailbox owner unlinking the only link removes the logged activity, audited by ids', async () => {
  const env = await loggedEmail();
  assert.equal(statusOf(unlink(env, BANKER)), 0);
  assert.equal(count(env.db, 'activities'), 0);
  assert.equal(count(env.db, 'activity_links'), 0);
  assert.equal(count(env.db, 'mail_messages'), 1);
  const audit = env.db
    .prepare("SELECT before_json FROM audit_log WHERE command = 'mail.unlinkMessage'")
    .all();
  assert.ok(audit.length >= 1);
  assert.ok(!JSON.stringify(audit).includes('Line of credit'));
});

test('the record owner and admins may unlink; a manager who owns nothing may not', async () => {
  const env = await loggedEmail();
  run(env.db, ADMIN, 'contact.setOwner', { id: env.contact, ownerId: OTHER_BANKER.id }, 1);
  assert.equal(statusOf(unlink(env, MANAGER)), 403);
  assert.equal(statusOf(unlink(env, OTHER_BANKER)), 0);
  const second = await loggedEmail();
  assert.equal(statusOf(unlink(second, ADMIN)), 0);
});

test('an unlinked email stays off the timeline when another mailbox sees it again', async () => {
  const env = await loggedEmail();
  const message = env.db.prepare('SELECT internet_message_id AS id FROM mail_messages').get() as {
    id: string;
  };
  run(env.db, BANKER, 'mail.unlinkMessage', { id: env.activity, linkId: env.linkId });
  const second = connectMailbox(env.db, OTHER_BANKER, env.graph, 'other@cu.example');
  env.graph.on('mailFolders/inbox', () =>
    deltaPage([graphMessage({ internetMessageId: message.id })], { delta: `${DELTA}/inbox/o1` }),
  );
  env.graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/o1` }));
  assert.equal(await syncConnection(env.db, second.connectionId, second.deps), 'synced');
  assert.equal(count(env.db, 'activities'), 0);
});

type Reply = { status: number; text: string };

async function asActor(
  db: DatabaseSync,
  actor: Actor,
  body: (
    get: (path: string) => Promise<Reply>,
    post: (path: string) => Promise<Reply>,
  ) => Promise<void>,
) {
  const token = createSession(db, actor.id);
  const row = db.prepare('SELECT csrf_token FROM sessions WHERE user_id = ?').get(actor.id) as {
    csrf_token: string;
  };
  const server = createApp(db, 'entra', {
    entra: { ...ENTRA, publicOrigin: 'http://x.test' },
    mailKey: MAIL_KEY,
    staffDomains: STAFF_DOMAINS,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { cookie: `crm_session=${token}`, origin: 'http://x.test' };
  const read = async (response: Response) => ({
    status: response.status,
    text: await response.text(),
  });
  try {
    await body(
      async (path) => read(await fetch(base + path, { headers, redirect: 'manual' })),
      async (path) =>
        read(
          await fetch(base + path, {
            method: 'POST',
            headers,
            redirect: 'manual',
            body: new URLSearchParams({ _csrf: row.csrf_token, idempotencyKey: randomUUID() }),
          }),
        ),
    );
  } finally {
    server.close();
  }
}

test('the stored message opens for its mailbox owner and admins, and is a 404 for others', async () => {
  const env = await loggedEmail();
  const path = `/activities/${env.activity}/message`;
  await asActor(env.db, BANKER, async (get) => {
    const page = await get(path);
    assert.equal(page.status, 200);
    assert.match(page.text, /Line of credit/);
    assert.match(page.text, /owner@acme\.example/);
    assert.match(page.text, /banker@cu\.example/);
  });
  await asActor(env.db, ADMIN, async (get) => assert.equal((await get(path)).status, 200));
  await asActor(env.db, OTHER_BANKER, async (get) => assert.equal((await get(path)).status, 404));
  await asActor(env.db, ANALYST, async (get) => assert.equal((await get(path)).status, 404));
});

test('timeline shows the controls to the owner only, and the unlink button removes the email', async () => {
  const env = await loggedEmail();
  const timeline = `/contacts/${env.contact}`;
  await asActor(env.db, OTHER_BANKER, async (get) => {
    const text = (await get(timeline)).text;
    assert.match(text, /Line of credit/);
    assert.doesNotMatch(text, /View message|Unlink from this record/);
  });
  await asActor(env.db, BANKER, async (get, post) => {
    const text = (await get(timeline)).text;
    assert.match(text, /View message/);
    assert.match(text, /Unlink from this record/);
    const reply = await post(`/activities/${env.activity}/links/${env.linkId}/unlink-email`);
    assert.equal(reply.status, 303);
  });
  assert.equal(count(env.db, 'activities'), 0);
  await asActor(env.db, ADMIN, async (_get, post) => {
    assert.equal(
      (await post(`/activities/${env.activity}/links/${env.linkId}/unlink-email`)).status,
      404,
    );
  });
});

test('another banker cannot unlink through the route', async () => {
  const env = await loggedEmail();
  await asActor(env.db, OTHER_BANKER, async (_get, post) => {
    const reply = await post(`/activities/${env.activity}/links/${env.linkId}/unlink-email`);
    assert.equal(reply.status, 403);
  });
  assert.equal(count(env.db, 'activities'), 1);
});

test('each sync run prunes skipped-mail counts older than 14 days', async () => {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const { connectionId, deps } = connectMailbox(db, BANKER, graph);
  const insert = db.prepare(
    "INSERT INTO mail_skip_counts (connection_id, day, reason, count) VALUES (?, ?, 'draft', 1)",
  );
  insert.run(connectionId, '2026-11-20');
  insert.run(connectionId, '2026-11-26');
  insert.run(connectionId, '2026-12-05');
  const clock = () => new Date('2026-12-10T12:00:00Z');
  await syncAllDue(db, { ...deps, clock });
  const days = db.prepare('SELECT day FROM mail_skip_counts ORDER BY day').all() as {
    day: string;
  }[];
  assert.deepEqual(
    days.map((row) => row.day),
    ['2026-11-26', '2026-12-05'],
  );
  assert.equal(MAIL_ACTOR.id, 'system:mail');
});

test('the paused notice names the reason in plain words', () => {
  assert.match(
    syncNotice('paused', 'Reconnect needed') ?? '',
    /no longer accepts the saved sign-in/,
  );
  assert.match(
    syncNotice('paused', 'Closed by admin.') ?? '',
    /paused: Closed by admin\. Reconnect/,
  );
  assert.equal(syncNotice('synced', 'Reconnect needed'), 'Sync finished.');
  assert.match(syncNotice('paused', null) ?? '', /^Outlook connection is paused/);
});

test('every page has a header search box, prefilled on the results page', async () => {
  const db = freshDatabase();
  await asActor(db, BANKER, async (get) => {
    const home = (await get('/companies')).text;
    assert.match(home, /<form class="search" method="get" action="\/search" role="search">/);
    const results = (await get('/search?q=birch%20dental')).text;
    assert.match(results, /name="q"\s+value="birch dental"/);
  });
});

test('a second mailbox seeing an email does not restore a deal link staff removed', async () => {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const { connectionId, deps } = connectMailbox(db, BANKER, graph);
  const contact = run(db, BANKER, 'contact.create', {
    firstName: 'Pat',
    lastName: 'Owner',
    email: 'owner@acme.example',
  }).id;
  const deal = makeDeal(db);
  db.prepare('UPDATE deals SET primary_contact_id = ? WHERE id = ?').run(contact, deal);
  graph.on('mailFolders/inbox', () =>
    deltaPage([graphMessage({ subject: 'Line of credit' })], { delta: `${DELTA}/inbox/d1` }),
  );
  graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
  assert.equal(await syncConnection(db, connectionId, deps), 'synced');
  const activity = (db.prepare('SELECT id FROM activities').get() as { id: string }).id;
  const dealLink = db
    .prepare('SELECT id FROM activity_links WHERE activity_id = ? AND deal_id = ?')
    .get(activity, deal) as { id: string };
  run(db, BANKER, 'mail.unlinkMessage', { id: activity, linkId: dealLink.id });
  const message = db.prepare('SELECT internet_message_id AS id FROM mail_messages').get() as {
    id: string;
  };
  const second = connectMailbox(db, OTHER_BANKER, graph, 'other@cu.example');
  graph.on('mailFolders/inbox', () =>
    deltaPage([graphMessage({ internetMessageId: message.id })], { delta: `${DELTA}/inbox/o1` }),
  );
  graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/o1` }));
  assert.equal(await syncConnection(db, second.connectionId, second.deps), 'synced');
  assert.equal(count(db, 'mail_sightings'), 2);
  assert.equal(
    db
      .prepare('SELECT 1 FROM activity_links WHERE activity_id = ? AND deal_id = ?')
      .get(activity, deal),
    undefined,
  );
});

function addCompanyLink(env: Env, companyId: string): string {
  const id = randomUUID();
  env.db
    .prepare(
      `INSERT INTO activity_links (id, activity_id, company_id, link_source, created_by, created_at)
       VALUES (?, ?, ?, 'system', ?, '2026-01-01T00:00:00Z')`,
    )
    .run(id, env.activity, companyId, BANKER.id);
  return id;
}

test('unlinking can take the company link that came with it, in one command', async () => {
  const env = await loggedEmail();
  const companyLink = addCompanyLink(env, addCompany(env.db, 'Acme Bakery LLC'));
  await asActor(env.db, BANKER, async (get) => {
    const page = await get(`/activities/${env.activity}/links/${env.linkId}/unlink-email`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Company: Acme Bakery LLC/);
    assert.match(page.text, new RegExp(`name="alsoLinkIds" value="${companyLink}"`));
  });
  run(env.db, BANKER, 'mail.unlinkMessage', {
    id: env.activity,
    linkId: env.linkId,
    alsoLinkIds: [companyLink],
  });
  assert.equal(count(env.db, 'activity_links'), 0);
  assert.equal(count(env.db, 'activities'), 0);
  const audit = env.db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'activity_link'")
    .get() as { n: number };
  assert.equal(audit.n, 2);
});

test('unlinking one link leaves the others when none are ticked', async () => {
  const env = await loggedEmail();
  addCompanyLink(env, addCompany(env.db, 'Acme Bakery LLC'));
  run(env.db, BANKER, 'mail.unlinkMessage', { id: env.activity, linkId: env.linkId });
  assert.equal(count(env.db, 'activity_links'), 1);
  assert.equal(count(env.db, 'activities'), 1);
});

test('another banker is refused the extra links, and nothing changes', async () => {
  const env = await loggedEmail();
  const companyLink = addCompanyLink(env, addCompany(env.db, 'Acme Bakery LLC'));
  run(env.db, ADMIN, 'contact.setOwner', { id: env.contact, ownerId: OTHER_BANKER.id }, 1);
  const attempt = (alsoLinkIds: string[]) => () =>
    run(env.db, OTHER_BANKER, 'mail.unlinkMessage', {
      id: env.activity,
      linkId: env.linkId,
      alsoLinkIds,
    });
  assert.equal(statusOf(attempt([companyLink])), 403);
  assert.equal(count(env.db, 'activity_links'), 2);
  assert.equal(statusOf(attempt([randomUUID()])), 404);
  await asActor(env.db, OTHER_BANKER, async (get) => {
    const page = await get(`/activities/${env.activity}/links/${env.linkId}/unlink-email`);
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /Acme Bakery/);
  });
  await asActor(env.db, ANALYST, async (get) => {
    assert.equal(
      (await get(`/activities/${env.activity}/links/${env.linkId}/unlink-email`)).status,
      403,
    );
  });
});

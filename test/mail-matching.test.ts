import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { syncConnection } from '../src/mail/sync-runner.ts';
import type { SyncDeps } from '../src/mail/sync-runner.ts';
import { FakeGraph, connectMailbox, deltaPage, graphMessage } from './fake-graph.ts';
import { BANKER, OTHER_BANKER, count, freshDatabase, run } from './helpers.ts';

const NOW = '2026-12-09T00:00:00.000Z';
const DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders';
let deltaCounter = 0;

function insert(db: DatabaseSync, table: string, values: Record<string, string | number>): string {
  const id = randomUUID();
  const all = { id, created_by: 'test', created_at: NOW, updated_at: NOW, ...values };
  const columns = Object.keys(all);
  db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  ).run(...Object.values(all));
  return id;
}

function addContact(db: DatabaseSync, name: string, email: string | null, archived = false) {
  const id = insert(db, 'contacts', { display_name: name, name_normalized: name.toLowerCase() });
  if (archived) {
    db.prepare('UPDATE contacts SET archived_at = ? WHERE id = ?').run(NOW, id);
  }
  if (email) {
    db.prepare(
      `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, created_at, updated_at)
       VALUES (?, ?, 'email', ?, ?, ?, ?)`,
    ).run(randomUUID(), id, email, email.toLowerCase(), NOW, NOW);
  }
  return id;
}

function addCompany(db: DatabaseSync, name: string): string {
  return insert(db, 'companies', { legal_name: name, name_normalized: name.toLowerCase() });
}

function employ(db: DatabaseSync, companyId: string, contactId: string, ended?: string): void {
  db.prepare(
    `INSERT INTO company_contacts (id, company_id, contact_id, role, ended_on, created_at, updated_at)
     VALUES (?, ?, ?, 'owner', ?, ?, ?)`,
  ).run(randomUUID(), companyId, contactId, ended ?? null, NOW, NOW);
}

function addDeal(db: DatabaseSync, companyId: string, contactId: string, status = 'open'): string {
  const stage = db
    .prepare('SELECT pipeline_id, id FROM pipeline_stages ORDER BY position LIMIT 1')
    .get() as { pipeline_id: string; id: string };
  const closed: Record<string, string> = status === 'open' ? {} : { closed_on: '2026-12-01' };
  if (status === 'lost') {
    closed.lost_reason = 'other';
  }
  const id = insert(db, 'deals', {
    name: 'Equipment loan',
    company_id: companyId,
    pipeline_id: stage.pipeline_id,
    stage_id: stage.id,
    product: 'term_loan',
    probability_bps: 1000,
    stage_entered_at: NOW,
    origin: 'manual',
    status,
    ...closed,
  });
  db.prepare(
    `INSERT INTO deal_contacts (deal_id, contact_id, role, created_by, created_at)
     VALUES (?, ?, 'owner', 'test', ?)`,
  ).run(id, contactId, NOW);
  return id;
}

type Setup = { db: DatabaseSync; graph: FakeGraph; id: string; deps: SyncDeps };

function setup(): Setup {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const connected = connectMailbox(db, BANKER, graph);
  return { db, graph, id: connected.connectionId, deps: connected.deps };
}

/** Scripts one inbox page and one sent page, then runs a sync. */
async function sync(
  env: { db: DatabaseSync; graph: FakeGraph; id: string; deps: SyncDeps },
  inbox: Record<string, unknown>[],
  sent: Record<string, unknown>[] = [],
) {
  deltaCounter += 1;
  env.graph.on('mailFolders/inbox', () =>
    deltaPage(inbox, { delta: `${DELTA}/inbox/d${deltaCounter}` }),
  );
  env.graph.on('mailFolders/sentitems', () =>
    deltaPage(sent, { delta: `${DELTA}/sentitems/d${deltaCounter}` }),
  );
  return syncConnection(env.db, env.id, env.deps);
}

function from(address: string) {
  return { from: { emailAddress: { address, name: 'Someone' } } };
}

function linksOf(db: DatabaseSync, activityId: string) {
  return db.prepare('SELECT * FROM activity_links WHERE activity_id = ?').all(activityId) as Record<
    string,
    string | null
  >[];
}

function skips(db: DatabaseSync): Record<string, number> {
  const rows = db
    .prepare('SELECT reason, sum(count) AS n FROM mail_skip_counts GROUP BY reason')
    .all() as {
    reason: string;
    n: number;
  }[];
  return Object.fromEntries(rows.map((row) => [row.reason, row.n]));
}

function activityRow(db: DatabaseSync) {
  return db.prepare('SELECT * FROM activities').get() as Record<string, string | number | null>;
}

test('mail with exactly one matching contact is stored once and logged as an email activity', async () => {
  const env = setup();
  const contact = addContact(env.db, 'Pat Owner', 'Owner@Acme.example');
  const company = addCompany(env.db, 'Acme');
  employ(env.db, company, contact);
  const deal = addDeal(env.db, company, contact);
  const message = graphMessage({
    subject: 'Line of credit',
    body: { content: 'x'.repeat(30_000) },
    ccRecipients: [{ emailAddress: { address: 'colleague@cu.example', name: 'Colleague' } }],
  });
  assert.equal(await sync(env, [message]), 'synced');
  assert.equal(count(env.db, 'mail_messages'), 1);
  assert.equal(count(env.db, 'activities'), 1);
  const stored = env.db.prepare('SELECT * FROM mail_messages').get() as Record<string, string>;
  assert.equal(stored.from_address, 'owner@acme.example');
  assert.equal(stored.body_text.length, 30_000);
  const recipients = env.db
    .prepare('SELECT address, role FROM mail_recipients ORDER BY address')
    .all();
  assert.deepEqual(
    recipients.map((row) => `${row.address}:${row.role}`),
    ['banker@cu.example:to', 'colleague@cu.example:cc'],
  );
  const sighting = env.db.prepare('SELECT * FROM mail_sightings').get() as Record<string, string>;
  assert.equal(sighting.folder, 'inbox');
  assert.equal(sighting.graph_id, message.id);
  const activity = activityRow(env.db);
  assert.equal(activity.kind, 'email');
  assert.equal(activity.origin, 'outlook');
  assert.equal(activity.direction, 'inbound');
  assert.equal(activity.subject, 'Line of credit');
  assert.equal(String(activity.body).length, 20_000);
  assert.equal(activity.occurred_at, '2026-12-01T15:00:05Z');
  assert.equal(activity.mail_message_id, stored.id);
  assert.equal(activity.created_by, 'system:mail');
  const links = linksOf(env.db, String(activity.id));
  assert.deepEqual(
    links.map((row) => row.contact_id ?? row.company_id ?? row.deal_id).sort(),
    [contact, company, deal].sort(),
  );
  assert.ok(
    links.every((row) => row.link_source === 'participant' || row.link_source === 'system'),
  );
  assert.equal(skips(env.db).no_contact, undefined);
});

test('sent mail is outbound and takes the sent time', async () => {
  const env = setup();
  const contact = addContact(env.db, 'Pat Owner', 'owner@acme.example');
  const sent = graphMessage({
    from: { emailAddress: { address: 'banker@cu.example', name: 'Banker' } },
    toRecipients: [{ emailAddress: { address: 'owner@acme.example', name: 'Pat' } }],
    sentDateTime: '2026-12-02T10:00:00Z',
    receivedDateTime: '2026-12-02T10:00:09Z',
  });
  await sync(env, [], [sent]);
  const activity = activityRow(env.db);
  assert.equal(activity.direction, 'outbound');
  assert.equal(activity.occurred_at, '2026-12-02T10:00:00Z');
  assert.equal(linksOf(env.db, String(activity.id))[0]?.contact_id, contact);
});

test('an address shared by two contacts never matches; an archived twin does not count', async () => {
  const env = setup();
  addContact(env.db, 'Pat One', 'shared@acme.example');
  addContact(env.db, 'Pat Two', 'shared@acme.example');
  const solo = addContact(env.db, 'Sam Solo', 'solo@acme.example');
  addContact(env.db, 'Sam Old', 'solo@acme.example', true);
  await sync(env, [
    graphMessage(from('shared@acme.example')),
    graphMessage(from('solo@acme.example')),
  ]);
  assert.equal(count(env.db, 'mail_messages'), 1);
  assert.equal(skips(env.db).no_contact, 1);
  assert.equal(linksOf(env.db, String(activityRow(env.db).id))[0]?.contact_id, solo);
});

test('internal-only mail is skipped, and credit union addresses never match a contact', async () => {
  const env = setup();
  addContact(env.db, 'Staff Contact', 'colleague@cu.example');
  const internal = graphMessage({
    ...from('colleague@cu.example'),
    toRecipients: [{ emailAddress: { address: 'banker@cu.example' } }],
  });
  await sync(env, [internal]);
  assert.equal(count(env.db, 'mail_messages'), 0);
  assert.deepEqual(skips(env.db), { internal_only: 1 });
});

test('a deal is linked only when the contact is on exactly one open deal', async () => {
  const env = setup();
  const one = addContact(env.db, 'One Deal', 'one@acme.example');
  const two = addContact(env.db, 'Two Deals', 'two@acme.example');
  const primary = addContact(env.db, 'Primary Only', 'primary@acme.example');
  const company = addCompany(env.db, 'Acme');
  const openDeal = addDeal(env.db, company, one);
  addDeal(env.db, company, one, 'won');
  addDeal(env.db, company, two);
  addDeal(env.db, company, two);
  const primaryDeal = addDeal(env.db, company, two);
  env.db.prepare('UPDATE deals SET primary_contact_id = ? WHERE id = ?').run(primary, primaryDeal);
  await sync(env, [
    graphMessage({ ...from('one@acme.example'), subject: 'one' }),
    graphMessage({ ...from('two@acme.example'), subject: 'two' }),
    graphMessage({ ...from('primary@acme.example'), subject: 'primary' }),
  ]);
  const dealOf = (subject: string) => {
    const activity = env.db.prepare('SELECT id FROM activities WHERE subject = ?').get(subject) as {
      id: string;
    };
    return linksOf(env.db, activity.id).flatMap((row) => row.deal_id ?? []);
  };
  assert.deepEqual(dealOf('two'), []);
  assert.deepEqual(dealOf('primary'), [primaryDeal]);
  assert.deepEqual(dealOf('one'), [openDeal]);
});

test('a contact on one open and one won deal links the open one only', async () => {
  const env = setup();
  const contact = addContact(env.db, 'One Deal', 'one@acme.example');
  const company = addCompany(env.db, 'Acme');
  const openDeal = addDeal(env.db, company, contact);
  addDeal(env.db, company, contact, 'won');
  addDeal(env.db, company, contact, 'lost');
  await sync(env, [graphMessage(from('one@acme.example'))]);
  const links = linksOf(env.db, String(activityRow(env.db).id));
  assert.deepEqual(
    links.flatMap((row) => row.deal_id ?? []),
    [openDeal],
  );
});

test('former employers are not linked', async () => {
  const env = setup();
  const contact = addContact(env.db, 'Pat', 'pat@acme.example');
  const old = addCompany(env.db, 'Old Co');
  const current = addCompany(env.db, 'New Co');
  employ(env.db, old, contact, '2026-01-01');
  employ(env.db, current, contact);
  await sync(env, [graphMessage(from('pat@acme.example'))]);
  const companies = linksOf(env.db, String(activityRow(env.db).id)).flatMap(
    (row) => row.company_id ?? [],
  );
  assert.deepEqual(companies, [current]);
});

test('the same message in two bankers mailboxes is stored once with two sightings and new links', async () => {
  const env = setup();
  const other = connectMailbox(env.db, OTHER_BANKER, env.graph, 'other@cu.example');
  const first = addContact(env.db, 'Pat One', 'one@acme.example');
  const shared = graphMessage({
    ...from('one@acme.example'),
    internetMessageId: '<same@mail.test>',
    toRecipients: [
      { emailAddress: { address: 'banker@cu.example' } },
      { emailAddress: { address: 'other@cu.example' } },
      { emailAddress: { address: 'two@acme.example' } },
    ],
  });
  await sync(env, [shared]);
  const second = addContact(env.db, 'Pat Two', 'two@acme.example');
  const theirs = { ...shared, id: 'graph-id-in-other-mailbox' };
  await sync({ db: env.db, graph: env.graph, id: other.connectionId, deps: other.deps }, [theirs]);
  assert.equal(count(env.db, 'mail_messages'), 1);
  assert.equal(count(env.db, 'activities'), 1);
  assert.equal(count(env.db, 'mail_sightings'), 2);
  const contacts = linksOf(env.db, String(activityRow(env.db).id)).flatMap(
    (row) => row.contact_id ?? [],
  );
  assert.deepEqual(contacts.sort(), [first, second].sort());
});

test('a 410 resync returns the same messages without duplicating anything', async () => {
  const env = setup();
  addContact(env.db, 'Pat One', 'one@acme.example');
  const message = graphMessage(from('one@acme.example'));
  await sync(env, [message]);
  env.graph.on('mailFolders/inbox/d', () =>
    Response.json({ error: { code: 'SyncStateNotFound' } }, { status: 410 }),
  );
  env.graph.on('$filter=', () => deltaPage([message], { delta: `${DELTA}/inbox/fresh` }));
  env.graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/fresh` }));
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'synced');
  assert.equal(count(env.db, 'mail_messages'), 1);
  assert.equal(count(env.db, 'activities'), 1);
  assert.equal(count(env.db, 'mail_sightings'), 1);
});

test('every skip reason is counted and nothing else is kept', async () => {
  const env = setup();
  addContact(env.db, 'Pat One', 'one@acme.example');
  addContact(env.db, 'Pat Two', 'two@acme.example');
  addContact(env.db, 'Pat Three', 'three@acme.example');
  run(env.db, BANKER, 'mailExclusion.add', { value: 'two@acme.example' });
  run(env.db, BANKER, 'mailExclusion.add', { value: '@Blocked.example' });
  addContact(env.db, 'Pat Four', 'four@blocked.example');
  const tag = 'UNIQUE-SUBJECT';
  let subjectIndex = 0; // letters, not random ids: a digit run can trip the number filter
  const base = (extra: Record<string, unknown>) =>
    graphMessage({
      ...from('one@acme.example'),
      subject: `${tag} ${'abcdefghij'[subjectIndex++]}`,
      ...extra,
    });
  await sync(env, [
    base({ isDraft: true }),
    base({ '@odata.type': '#microsoft.graph.eventMessageRequest' }),
    base({ categories: ['Blue', 'crm PRIVATE'] }),
    base(from('two@acme.example')),
    base(from('four@blocked.example')),
    base({ subject: `${tag} SSN 123-45-6789` }),
    base({ body: { content: 'Our routing number is 021000021' } }),
    base(from('nobody@unknown.example')),
    base({
      ...from('colleague@cu.example'),
      toRecipients: [{ emailAddress: { address: 'banker@cu.example' } }],
    }),
  ]);
  assert.deepEqual(skips(env.db), {
    draft: 1,
    invitation: 1,
    private: 1,
    excluded: 2,
    sensitive: 2,
    no_contact: 1,
    internal_only: 1,
  });
  assert.equal(count(env.db, 'mail_messages'), 0);
  assert.equal(count(env.db, 'mail_recipients'), 0);
  assert.equal(count(env.db, 'mail_sightings'), 0);
  assert.equal(count(env.db, 'activities'), 0);
  const kept = JSON.stringify(env.db.prepare('SELECT * FROM mail_skip_counts').all());
  assert.ok(!kept.includes(tag));
  assert.ok(!kept.includes('acme.example'));
});

test('a message given the CRM private category later hides its activity but keeps the mail', async () => {
  const env = setup();
  addContact(env.db, 'Pat One', 'one@acme.example');
  const message = graphMessage(from('one@acme.example'));
  await sync(env, [message]);
  assert.equal(activityRow(env.db).hidden_at, null);
  await sync(env, [{ ...message, categories: ['CRM private'] }]);
  const activity = activityRow(env.db);
  assert.equal(activity.hidden_by, 'system:mail');
  assert.equal(activity.hidden_reason, 'Marked CRM private in Outlook');
  assert.ok(activity.hidden_at);
  assert.equal(count(env.db, 'mail_messages'), 1);
  assert.equal(skips(env.db).private, 1);
  const audit = env.db
    .prepare(
      "SELECT * FROM audit_log WHERE record_type = 'activity' AND after_json LIKE '%CRM private%'",
    )
    .all();
  assert.equal(audit.length, 1);
});

test('mail sync audit rows carry ids and counts, never subjects, bodies or addresses', async () => {
  const env = setup();
  addContact(env.db, 'Pat One', 'one@acme.example');
  await sync(env, [
    graphMessage({
      ...from('one@acme.example'),
      subject: 'Confidential subject',
      body: { content: 'Confidential body text' },
    }),
  ]);
  const audit = JSON.stringify(env.db.prepare('SELECT * FROM audit_log').all());
  for (const secret of ['Confidential', 'one@acme.example', 'Pat One']) {
    assert.ok(!audit.includes(secret), secret);
  }
  assert.match(audit, /mail_sync_page/);
  assert.match(audit, /mail_message/);
});

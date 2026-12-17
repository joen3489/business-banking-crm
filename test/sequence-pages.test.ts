import assert from 'node:assert/strict';
import { test } from 'node:test';
import { close, connect, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';
import { emailExtras } from '../src/http/email-routes.ts';
import { contactSequencePanel } from '../src/http/pages/sequence-panels.ts';
import type { RouteContext } from '../src/http/router.ts';
import { sequenceRoutes } from '../src/http/sequence-routes.ts';
import { ADMIN, BANKER, freshDatabase, run } from './helpers.ts';

function sequenceId(harness: Harness, name: string): string {
  return (harness.db.prepare('SELECT id FROM sequences WHERE name = ?').get(name) as { id: string })
    .id;
}

async function postMany(
  harness: Harness,
  browser: Browser,
  path: string,
  pairs: [string, string][],
) {
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: browser.cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams([
      ['_csrf', browser.csrf],
      ['idempotencyKey', crypto.randomUUID()],
      ...pairs,
    ]).toString(),
  });
}

const BROKER = 'Broker intro, 3 touches';

test('the shared sequence page shows its steps, a preview and one enrollment stopped as replied', async () => {
  const harness = await start();
  const marcus = await signIn(harness, 'marcus');
  const list = await (await get(harness, marcus, '/admin/sequences')).text();
  assert.match(list, /Broker intro, 3 touches/);
  const text = await (
    await get(harness, marcus, `/sequences/${sequenceId(harness, BROKER)}`)
  ).text();
  assert.match(text, /Stopped: replied/);
  assert.match(text, /Intro to business banking/);
  assert.match(text, /\+3 business days/);
  assert.match(text, /Preview/);
  await close(harness);
});

test('the preview flags a merge field with no value and an unknown one blocks enrolling', async () => {
  const harness = await start();
  const marcus = await signIn(harness, 'marcus');
  const created = await post(harness, marcus, '/admin/sequences', {
    name: 'Flagged',
    dailyLimit: '50',
    windowStart: '08:00',
    windowEnd: '17:00',
    businessDaysOnly: 'on',
  });
  assert.equal(created.status, 303);
  const id = sequenceId(harness, 'Flagged');
  const template = harness.db
    .prepare(
      "INSERT INTO email_templates (id, name, subject, body, scope, created_at, updated_at) VALUES ('t-bad', 'Bad', 'Hi {{contact.nickname}}', '{{deal.name}}', 'shared', 'x', 'x') RETURNING id",
    )
    .get() as { id: string };
  const added = await post(harness, marcus, `/sequences/${id}/steps`, {
    templateId: template.id,
    delayBusinessDays: '0',
    stopOnReply: 'on',
  });
  assert.equal(added.status, 303);
  const text = await (await get(harness, marcus, `/sequences/${id}`)).text();
  assert.match(text, /Needs attention/);
  assert.match(text, /Step 1: \{\{contact\.nickname\}\} is not a merge field/);
  await close(harness);
});

async function previewFor(harness: Harness, priya: Browser, ids: string[]) {
  const broker = sequenceId(harness, BROKER);
  const pairs = ids.map((id): [string, string] => ['contactId', id]);
  return postMany(harness, priya, '/sequences/enroll/preview', [['sequenceId', broker], ...pairs]);
}

test('a contact page offers the sequence picker; the preview lists who is skipped and why', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const contact = harness.seed.contacts[20]?.[0] ?? '';
  const page = await (await get(harness, priya, `/contacts/${contact}`)).text();
  assert.match(page, /Preview enrollment/);
  const [stopped, active, archived, noEmail] = [11, 14, 21, 22].map(
    (index) => harness.seed.contacts[index]?.[0] ?? '',
  );
  harness.db
    .prepare('UPDATE contacts SET archived_at = ? WHERE id = ?')
    .run('2026-01-01', archived);
  harness.db
    .prepare("DELETE FROM contact_methods WHERE contact_id = ? AND kind = 'email'")
    .run(noEmail);
  const preview = await previewFor(harness, priya, [
    contact,
    stopped!,
    active!,
    archived!,
    noEmail!,
  ]);
  const text = await preview.text();
  assert.equal(preview.status, 200);
  assert.match(text, /Skipped: Already in this sequence/);
  assert.match(text, /Skipped: Contact is archived/);
  assert.match(text, /Skipped: No email address/);
  assert.match(text, /Enroll 2 people/);
  await close(harness);
});

test('confirming the preview enrolls the contacts and the contact page lists the sequence', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const contact = harness.seed.contacts[20]?.[0] ?? '';
  const done = await postMany(harness, priya, '/sequences/enroll', [
    ['sequenceId', sequenceId(harness, BROKER)],
    ['contactId', contact],
  ]);
  assert.equal(done.status, 303);
  const after = await (await get(harness, priya, `/contacts/${contact}`)).text();
  assert.match(after, /Broker intro, 3 touches/);
  assert.match(after, /Active/);
  await close(harness);
});

test('the contacts bulk bar, a prospect list and a deal each offer enrolling', async () => {
  const harness = await start();
  try {
    await bulkBarListAndDeal(harness);
  } finally {
    await close(harness);
  }
});

async function bulkBarListAndDeal(harness: Awaited<ReturnType<typeof start>>) {
  const priya = await signIn(harness, 'priya');
  const contacts = await (await get(harness, priya, '/contacts')).text();
  assert.match(contacts, /formaction="\/sequences\/enroll\/preview"/);
  // Priya's own list: the demo also holds a walled Special Assets list she must not open.
  const list = harness.db
    .prepare(
      `SELECT l.id FROM prospect_lists l JOIN users u ON u.id = l.owner_user_id
        WHERE u.email LIKE 'priya%' AND EXISTS (SELECT 1 FROM prospect_entries e WHERE e.list_id = l.id)
        ORDER BY l.name LIMIT 1`,
    )
    .get() as { id: string };
  const lister = priya;
  const prospects = await (await get(harness, lister, `/prospecting/${list.id}`)).text();
  assert.match(prospects, /Preview all \d+ shown by the filters/);
  assert.match(prospects, /form="enroll-entries"/);
  const filtered = await postMany(harness, lister, '/sequences/enroll/preview', [
    ['sequenceId', sequenceId(harness, BROKER)],
    ['listId', list.id],
    ['which', 'filtered'],
    ['filters', ''],
  ]);
  assert.equal(filtered.status, 200, await filtered.clone().text());
  const deal = harness.seed.deals[8] ?? '';
  const dealPage = await (await get(harness, priya, `/deals/${deal}`)).text();
  assert.match(dealPage, /name="contactId"/);
  assert.match(dealPage, /Preview enrollment/);
}

test('a banker sees only their own personal sequence; managers cannot open it', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  const marcus = await signIn(harness, 'marcus');
  assert.equal(
    (
      await post(harness, priya, '/sequences', {
        name: 'Private touches',
        dailyLimit: '50',
        windowStart: '08:00',
        windowEnd: '17:00',
        businessDaysOnly: 'on',
      })
    ).status,
    303,
  );
  const id = sequenceId(harness, 'Private touches');
  assert.equal((await get(harness, priya, `/sequences/${id}`)).status, 200);
  assert.equal((await get(harness, tom, `/sequences/${id}`)).status, 404);
  assert.equal((await get(harness, marcus, `/sequences/${id}`)).status, 404);
  assert.doesNotMatch(await (await get(harness, tom, '/sequences')).text(), /Private touches/);
  assert.equal((await get(harness, tom, '/admin/sequences')).status, 403);
  await close(harness);
});

test('analysts read sequences but get no enroll buttons and cannot enroll', async () => {
  const harness = await start();
  const lena = await signIn(harness, 'lena');
  const contact = harness.seed.contacts[20]?.[0] ?? '';
  assert.equal((await get(harness, lena, `/sequences/${sequenceId(harness, BROKER)}`)).status, 200);
  assert.doesNotMatch(
    await (await get(harness, lena, `/contacts/${contact}`)).text(),
    /Preview enrollment/,
  );
  const refused = await postMany(harness, lena, '/sequences/enroll/preview', [
    ['sequenceId', sequenceId(harness, BROKER)],
    ['contactId', contact],
  ]);
  assert.equal(refused.status, 403);
  await close(harness);
});

test('a banker unenrolls and pauses from the sequence page; the timeline says so', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const broker = sequenceId(harness, BROKER);
  const row = harness.db
    .prepare(
      "SELECT id, contact_id, version FROM sequence_enrollments WHERE status = 'active' LIMIT 1",
    )
    .get() as { id: string; contact_id: string; version: number };
  const paused = await post(harness, priya, `/sequences/enrollments/${row.id}/pause`, {
    expectedVersion: String(row.version),
  });
  assert.equal(paused.status, 303);
  const text = await (await get(harness, priya, `/sequences/${broker}`)).text();
  assert.match(text, /Resume/);
  const stopped = await post(harness, priya, `/sequences/enrollments/${row.id}/stop`, {
    expectedVersion: String(row.version + 1),
  });
  assert.equal(stopped.status, 303);
  const contact = await (await get(harness, priya, `/contacts/${row.contact_id}`)).text();
  assert.match(contact, /Sequence stopped: unenrolled/);
  await close(harness);
});

test('Today shows one line of sequences sending today', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  harness.db
    .prepare("UPDATE sequence_enrollments SET next_send_at = ? WHERE status = 'active'")
    .run(new Date(Date.now() - 3_600_000).toISOString());
  const text = await (await get(harness, priya, '/')).text();
  // The broker whose out-of-office reply did not stop them, and Yara in Priya's own sequence.
  assert.match(text, /Sequences sending today: 2/);
  await close(harness);
});

test('with CRM_MS_SEND off there is no enroll button and the enroll routes answer 404', async () => {
  const db = freshDatabase();
  const contact = run(db, ADMIN, 'contact.create', {
    firstName: 'Ann',
    lastName: 'Lee',
    email: 'ann@lee.test',
  }).id;
  const context = { auth: { mode: 'entra' }, actor: BANKER, db } as unknown as RouteContext;
  const extras = emailExtras(context, 'contact', contact);
  assert.equal(extras.sequencesOn, undefined);
  assert.equal(contactSequencePanel(db, BANKER, contact, extras), '');
  const route = sequenceRoutes.find((entry) => entry.pattern === '/sequences/enroll/preview');
  await assert.rejects(async () => route!.handler(context), { status: 404 });
});

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { configuredToday } from '../src/dates.ts';
import { createApp } from '../src/http/app.ts';
import type { ComposeView } from '../src/http/pages/email-compose.ts';
import { composePage } from '../src/http/pages/email-compose.ts';
import { addCompany, addContact, pipelineId } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';
import { addMember, buildTeams } from './sight-harness.ts';

type Reply = { status: number; text: string; location: string | null };

async function withApp<T>(
  db: DatabaseSync,
  body: (client: (actor: Actor) => Client) => Promise<T>,
): Promise<T> {
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    return await body((actor) => makeClient(db, base, actor));
  } finally {
    server.close();
  }
}

type Client = {
  get: (path: string) => Promise<Reply>;
  post: (path: string, fields?: Record<string, string>) => Promise<Reply>;
};

function makeClient(db: DatabaseSync, base: string, actor: Actor): Client {
  const token = createSession(db, actor.id);
  const csrf = findSession(db, token)?.csrfToken ?? '';
  const cookie = { cookie: `crm_session=${token}` };
  const reply = async (response: Response): Promise<Reply> => ({
    status: response.status,
    text: await response.text(),
    location: response.headers.get('location'),
  });
  return {
    get: async (path) => reply(await fetch(base + path, { headers: cookie, redirect: 'manual' })),
    post: async (path, fields = {}) =>
      reply(
        await fetch(base + path, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            ...cookie,
            'content-type': 'application/x-www-form-urlencoded',
            'sec-fetch-site': 'same-origin',
          },
          body: new URLSearchParams({
            _csrf: csrf,
            idempotencyKey: crypto.randomUUID(),
            ...fields,
          }),
        }),
      ),
  };
}

function userId(db: DatabaseSync, email: string): string {
  return (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string }).id;
}

test('the users page is one compact row per person with an Edit link and a filter', async () => {
  const db = freshDatabase();
  await withApp(db, async (client) => {
    const admin = client(ADMIN);
    const all = await admin.get('/admin/users');
    assert.equal(all.status, 200);
    assert.equal((all.text.match(/<tr>/g) ?? []).length, 6);
    assert.doesNotMatch(all.text, /action="\/admin\/users\/[^"]+\/(branch|team|disable)"/);
    assert.match(all.text, new RegExp(`href="/admin/users/${ADMIN.id}">Edit</a>`));
    assert.match(all.text, /Pre-register a user/);
    const found = await admin.get('/admin/users?q=analyst');
    assert.match(found.text, /test-analyst@example\.test/);
    assert.doesNotMatch(found.text, /test-banker@example\.test/);
    assert.match(found.text, /1 of 5 people/);
    const none = await admin.get('/admin/users?q=zzz');
    assert.match(none.text, /Nobody matches that/);
  });
});

test('a user edit page holds the forms, saves with a notice, and is for admins only', async () => {
  const db = freshDatabase();
  await withApp(db, async (client) => {
    const admin = client(ADMIN);
    const bankerId = userId(db, 'test-banker@example.test');
    const edit = await admin.get(`/admin/users/${bankerId}`);
    assert.equal(edit.status, 200);
    assert.match(edit.text, new RegExp(`action="/admin/users/${bankerId}/branch"`));
    assert.match(edit.text, new RegExp(`action="/admin/users/${bankerId}/team"`));
    assert.match(edit.text, new RegExp(`action="/admin/users/${bankerId}/disable"`));
    const version = (
      db.prepare('SELECT version FROM users WHERE id = ?').get(bankerId) as {
        version: number;
      }
    ).version;
    const saved = await admin.post(`/admin/users/${bankerId}/disable`, {
      expectedVersion: String(version),
    });
    assert.equal(saved.location, `/admin/users/${bankerId}?saved=log`);
    const after = await admin.get(saved.location ?? '');
    assert.match(after.text, /Saved\./);
    assert.match(after.text, /action="\/admin\/users\/[^"]+\/enable"/);
    assert.equal((await client(MANAGER).get(`/admin/users/${bankerId}`)).status, 403);
    assert.equal((await admin.get('/admin/users/not-a-user')).status, 404);
  });
});

test('a manager sees only people on teams they can see, with a hand-over link and no edit forms', async () => {
  const { db, actors } = buildTeams();
  await withApp(db, async (client) => {
    const page = await client(actors.northManager).get('/admin/users');
    assert.match(page.text, /north-banker/);
    assert.doesNotMatch(page.text, /east-banker/);
    assert.match(page.text, /\/handover">Hand over work/);
    assert.doesNotMatch(page.text, />Edit<\/a>/);
    const east = await client(actors.northManager).get(`/admin/users/${actors.eastBanker.id}`);
    assert.equal(east.status, 403);
  });
});

test('choice lists have jump links and folded sections, and the stored key is behind Technical name', async () => {
  const db = freshDatabase();
  await withApp(db, async (client) => {
    const admin = client(ADMIN);
    const page = await admin.get('/admin/choices');
    assert.match(
      page.text,
      /href="\/admin\/choices\?open=list-product_family#list-product_family"/,
    );
    assert.match(page.text, /<details class="card choice-list" id="list-product_family" >/);
    assert.doesNotMatch(page.text, /<details class="card choice-list"[^>]* open/);
    assert.match(page.text, /<summary>Technical name<\/summary>\s*Stored as <code>s_corp<\/code>/);
    const open = await admin.get('/admin/choices?open=list-product_family');
    assert.equal((open.text.match(/<details class="card choice-list"[^>]* open/g) ?? []).length, 1);
    assert.match(open.text, /id="list-product_family" open/);
    const added = await admin.post('/admin/choices', { list: 'deal_role', label: 'Underwriter' });
    assert.equal(added.location, '/admin/choices?saved=log&open=list-deal_role#list-deal_role');
  });
});

test('the Ask IT page lists the settings for IT, admins only, and Settings links to it', async () => {
  const db = freshDatabase();
  await withApp(db, async (client) => {
    const page = await client(ADMIN).get('/admin/ask-it');
    for (const name of ['CRM_TABLEAU_URL', 'CRM_APOLLO_API_KEY', 'CRM_MAIL_SYNC', 'CRM_MS_FILES']) {
      assert.match(page.text, new RegExp(name));
    }
    for (const name of ['CRM_MS_CALENDAR', 'CRM_MS_SEND', 'CRM_BACKUP_DIR', 'restore-drill']) {
      assert.match(page.text, new RegExp(name));
    }
    assert.match(page.text, /needs the CRM restarted/);
    assert.match((await client(ADMIN).get('/admin')).text, /href="\/admin\/ask-it"/);
    assert.equal((await client(MANAGER).get('/admin/ask-it')).status, 403);
  });
});

function composeView(to: string, staffDomains: string[]): ComposeView {
  return {
    context: { label: 'Acme', contactIds: [] },
    action: '/x/email',
    back: { label: 'Acme', href: '/x' },
    state: {
      to,
      cc: '',
      subject: '',
      body: '',
      libraryId: '',
      templateId: '',
      fileId: '',
      warnings: [],
    },
    templates: [],
    addresses: [],
    files: [],
    filesNote: '',
    library: [{ id: 'f1', label: 'Rate sheet' }],
    staffDomains,
    unknownCc: [],
  } as unknown as ComposeView;
}

test('Insert library link is hidden when a recipient is outside the credit union', () => {
  const staff = ['cu.example'];
  const outside = String(composePage(composeView('pat@acme.example', staff)));
  assert.doesNotMatch(outside, /Insert library link/);
  assert.match(outside, /Library links are not offered because a recipient is outside/);
  const inside = String(composePage(composeView('sam@cu.example', staff)));
  assert.match(inside, /Insert library link/);
  const mixed = String(composePage(composeView('sam@cu.example, pat@acme.example', staff)));
  assert.doesNotMatch(mixed, /Insert library link/);
});

function wonDeal(db: DatabaseSync, product: string) {
  const deal = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: pipelineId(db, product === 'deposits' ? 'deposits' : 'commercial'),
    product,
    termMonths: 60,
    requestedAmountCents: 250_000_00,
  });
  return deal;
}

test('winning a lending deal offers to add the booked loan, pre-filled from the deal', async () => {
  const db = freshDatabase();
  const deal = wonDeal(db, 'term_loan');
  const deposit = wonDeal(db, 'deposits');
  await withApp(db, async (client) => {
    const banker = client(BANKER);
    const won = await banker.post(`/deals/${deal.id}/win`, {
      expectedVersion: String(deal.version),
      closedAmountDollars: '240000.00',
      closedOn: '2026-12-10',
    });
    assert.equal(won.location, `/deals/${deal.id}?saved=won&deal=${deal.id}&loan=1`);
    const landed = await banker.get(won.location ?? '');
    assert.match(landed.text, /Saved\. Deal won\./);
    assert.match(
      landed.text,
      new RegExp(`href="/loans/new\\?dealId=${deal.id}"\\s*>\\s*Add the booked loan`),
    );
    const form = await banker.get(`/loans/new?dealId=${deal.id}`);
    assert.match(form.text, /Book a loan from this deal/);
    assert.match(form.text, /240,000/);
    const other = await banker.post(`/deals/${deposit.id}/win`, {
      expectedVersion: String(deposit.version),
      closedAmountDollars: '1000.00',
      closedOn: '2026-12-10',
    });
    assert.equal(other.location, `/deals/${deposit.id}?saved=won&deal=${deposit.id}`);
    assert.doesNotMatch((await banker.get(other.location ?? '')).text, /Add the booked loan/);
  });
});

function maturingLoan(db: DatabaseSync, actor: Actor, number: string, on: string) {
  const loan = run(db, actor, 'loan.create', {
    borrowerCompanyId: addCompany(db, `${number} Foods`),
    product: 'term_loan',
    originalAmountCents: 500_000_00,
    loanNumber: number,
    status: 'booked',
    maturityOn: on,
  });
  const balance = { id: loan.id, currentBalanceCents: 420_000_00, balanceAsOf: '2026-12-01' };
  run(db, actor, 'loan.updateBalance', balance, loan.version);
  return loan;
}

test('key dates get Create task and Start renewal deal, filled in from the loan', async () => {
  const { db, actors } = buildTeams();
  const soon = new Date(Date.parse(configuredToday()) + 20 * 86_400_000).toISOString().slice(0, 10);
  const north = maturingLoan(db, actors.northBanker, 'N-100', soon);
  const east = maturingLoan(db, actors.eastBanker, 'E-200', soon);
  await withApp(db, async (client) => {
    const page = await client(actors.northBanker).get('/key-dates');
    assert.match(page.text, /N-100 Foods/);
    const task = new RegExp(
      `href="(/tasks/new\\?[^"]*loanId=${north.id}[^"]*)"\\s*>\\s*Create task`,
    );
    assert.match(page.text, task);
    assert.match(page.text, /Start renewal deal/);
    assert.doesNotMatch(page.text, /E-200/);
    assert.ok(!page.text.includes(east.id));
    const taskHref = (task.exec(page.text)?.[1] ?? '').replaceAll('&amp;', '&');
    const form = await client(actors.northBanker).get(taskHref);
    assert.match(form.text, /value="Loan N-100 matures: N-100 Foods"/);
    assert.match(form.text, new RegExp(`value="${soon}"`));
    const renewal = /href="(\/deals\/new\?[^"]*)"\s*>\s*Start renewal deal/.exec(page.text);
    const deal = await client(actors.northBanker).get(
      (renewal?.[1] ?? '').replaceAll('&amp;', '&'),
    );
    assert.match(deal.text, /value="Renewal: N-100 Foods"/);
    assert.match(deal.text, /value="420000\.00"/);
    assert.match(deal.text, new RegExp(`name="expectedCloseOn"[^>]*value="${soon}"`));
    const reader = addMember(db, 'north-analyst-2', 'analyst', unitOf(db, actors.northBanker));
    const analyst = await client(reader).get('/key-dates');
    assert.doesNotMatch(analyst.text, /Create task/);
  });
});

function unitOf(db: DatabaseSync, actor: Actor): string {
  return (db.prepare('SELECT unit_id FROM users WHERE id = ?').get(actor.id) as { unit_id: string })
    .unit_id;
}

function meetAt(db: DatabaseSync, banker: Actor, eventId: string, contactId: string) {
  run(db, banker, 'activity.log', {
    kind: 'meeting',
    subject: 'Met at the breakfast',
    contactId,
    eventId,
  });
}

function followUps(db: DatabaseSync, contactId: string) {
  return db
    .prepare('SELECT title, type, due_on, owner_id FROM tasks WHERE contact_id = ?')
    .all(contactId) as { title: string; type: string; due_on: string; owner_id: string }[];
}

test('a missing follow-up ("No follow-up") on the event page becomes one click, with the card flow defaults', async () => {
  const { db, actors } = buildTeams();
  const event = run(db, ADMIN, 'event.create', { name: 'Chamber breakfast', heldOn: '2026-12-01' });
  const mine = addContact(db, 'Wes Hartigan');
  const theirs = addContact(db, 'Eastern Visitor');
  meetAt(db, actors.northBanker, event.id, mine);
  meetAt(db, actors.eastBanker, event.id, theirs);
  await withApp(db, async (client) => {
    const banker = client(actors.northBanker);
    const before = await banker.get(`/events/${event.id}`);
    assert.match(before.text, /No follow-up/);
    assert.match(before.text, /action="\/events\/[^"]+\/follow-up"/);
    assert.doesNotMatch(before.text, /Eastern Visitor/);
    const added = await banker.post(`/events/${event.id}/follow-up`, { contactId: mine });
    assert.equal(added.location, `/events/${event.id}?saved=log`);
    const [task] = followUps(db, mine);
    assert.equal(task?.title, 'Follow up with Wes Hartigan');
    assert.equal(task?.type, 'follow_up');
    assert.equal(task?.owner_id, actors.northBanker.id);
    assert.ok((task?.due_on ?? '') > configuredToday());
    const after = await banker.get(added.location ?? '');
    assert.match(after.text, /Saved\./);
    assert.doesNotMatch(after.text, /No follow-up/);
    assert.doesNotMatch(after.text, /action="\/events\/[^"]+\/follow-up"/);
    const refused = await banker.post(`/events/${event.id}/follow-up`, { contactId: theirs });
    assert.equal(refused.status, 404);
    assert.equal(followUps(db, theirs).length, 0);
    const reader = client(ANALYST);
    assert.doesNotMatch((await reader.get(`/events/${event.id}`)).text, /Add follow-up/);
    assert.equal(
      (await reader.post(`/events/${event.id}/follow-up`, { contactId: mine })).status,
      403,
    );
  });
});

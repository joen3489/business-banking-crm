import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { sightOf } from '../src/auth/sight.ts';
import { savedListOwners } from '../src/commands/user-preferences.ts';
import { createApp } from '../src/http/app.ts';
import { searchAll, didYouMean } from '../src/http/pages/search.ts';
import { addCompany, dealRow, pipelineId } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import { addDealFor, buildTeams } from './sight-harness.ts';

type Harness = { db: DatabaseSync; server: Server; base: string };

async function start(db = freshDatabase()): Promise<Harness> {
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
    post: (path: string, fields: Record<string, string>) =>
      fetch(`${harness.base}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...headers,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        },
        body: new URLSearchParams({ _csrf: csrf, idempotencyKey: crypto.randomUUID(), ...fields }),
      }),
  };
}

function makeDeal(db: DatabaseSync, name: string, company = `${name} Co`, actor = BANKER) {
  return run(db, actor, 'deal.create', {
    companyId: addCompany(db, company),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name,
    requestedAmountCents: 100_000,
  });
}

function titlesFor(db: DatabaseSync, actor: Actor, text: string): string[] {
  return searchAll(db, sightOf(db, actor), text).flatMap((group) =>
    group.hits.map((hit) => `${group.label}:${hit.title}`),
  );
}

test('search takes words in any order, each the start of a word', () => {
  const db = freshDatabase();
  makeDeal(db, 'Larkspur Dental Group Term loan', 'Larkspur Dental Group');
  makeDeal(db, 'Harrow Street Brewing line', 'Harrow Street Brewing');
  assert.ok(titlesFor(db, BANKER, 'dental term').includes('Deals:Larkspur Dental Group Term loan'));
  assert.ok(titlesFor(db, BANKER, 'term dent').includes('Deals:Larkspur Dental Group Term loan'));
  assert.ok(titlesFor(db, BANKER, 'brew harr').includes('Companies:Harrow Street Brewing'));
  assert.deepEqual(titlesFor(db, BANKER, 'dental zebra'), []);
});

test('search finds trade names and email addresses', () => {
  const db = freshDatabase();
  const company = run(db, BANKER, 'company.create', {
    legalName: 'Oak Holdings LLC',
    dbaName: 'Corner Bakery',
  });
  assert.ok(titlesFor(db, BANKER, 'bakery').includes('Companies:Oak Holdings LLC'));
  const contact = run(db, BANKER, 'contact.create', {
    firstName: 'Pat',
    lastName: 'Baker',
    companyId: company.id,
    email: 'pat@cornerbakery.example',
  });
  assert.ok(contact.id);
  assert.ok(titlesFor(db, BANKER, 'cornerbakery').some((title) => title.startsWith('Contacts:')));
});

test('search finds the text of a note, call and logged email subject with a snippet', () => {
  const db = freshDatabase();
  const deal = makeDeal(db, 'Acme Expansion');
  run(db, BANKER, 'activity.log', {
    kind: 'call',
    subject: 'Spoke with owner',
    body: 'They want the equipment financed before the Quincy warehouse lease renews.',
    dealId: deal.id,
  });
  const groups = searchAll(db, sightOf(db, BANKER), 'quincy');
  const notes = groups.find((group) => group.label === 'Notes and calls');
  assert.equal(notes?.total, 1);
  assert.match(notes?.hits[0]?.detail ?? '', /Quincy warehouse/);
  assert.equal(notes?.hits[0]?.href, `/deals/${deal.id}`);
  assert.equal(titlesFor(db, BANKER, 'spoke owner').length, 1);
});

test('hidden deals and the notes on them never match for another team', () => {
  const world = buildTeams();
  const { db, actors, deals, companyId } = world;
  run(db, actors.eastBanker, 'activity.log', {
    kind: 'note',
    subject: 'Secret',
    body: 'zanzibar covenant waiver',
    dealId: deals.east,
  });
  run(db, actors.eastBanker, 'activity.log', {
    kind: 'note',
    subject: 'Shared',
    body: 'zanzibar visit',
    companyId,
  });
  assert.ok(titlesFor(db, actors.eastBanker, 'zanzibar covenant').length > 0);
  assert.deepEqual(titlesFor(db, actors.northBanker, 'zanzibar covenant'), []);
  assert.deepEqual(titlesFor(db, actors.northBanker, 'east deal'), []);
  assert.ok(titlesFor(db, actors.eastBanker, 'east deal').includes('Deals:East deal'));
  addDealFor(db, companyId, actors.northBanker, 'Zanzibar deal');
  assert.deepEqual(
    titlesFor(db, actors.eastBanker, 'zanzibar deal').filter((t) => t.startsWith('Deals:')),
    [],
  );
});

test('no results suggests the closest names within two edits', () => {
  const db = freshDatabase();
  makeDeal(db, 'Harrow Street Brewing line', 'Harrow Street Brewing');
  const sight = sightOf(db, BANKER);
  assert.equal(didYouMean(db, sight, 'harow'), 'Harrow');
  assert.equal(didYouMean(db, sight, 'brewery'), 'Brewing');
  assert.equal(didYouMean(db, sight, 'harow brewing'), 'Harrow brewing');
  assert.equal(didYouMean(db, sight, 'qqqqqq'), null);
  assert.equal(didYouMean(db, sight, 'abc'), null);
});

test('the search page shows the suggestion and the header lists recent records in a datalist', async () => {
  const harness = await start();
  try {
    makeDeal(harness.db, 'Harrow Street Brewing line', 'Harrow Street Brewing');
    const banker = client(harness, BANKER);
    const page = await (await banker.get('/search?q=harow')).text();
    assert.match(page, /Did you mean\s+<a href="\/search\?q=Harrow">Harrow<\/a>\?/);
    assert.match(page, /<datalist id="search-recents">/);
    assert.match(page, /<option value="Harrow Street Brewing line">/);
    const other = await (await client(harness, OTHER_BANKER).get('/')).text();
    assert.doesNotMatch(other, /<option value="Harrow/);
  } finally {
    harness.server.close();
  }
});

test('an exact loan number still jumps straight to the loan', async () => {
  const harness = await start();
  try {
    const deal = makeDeal(harness.db, 'Loan Deal');
    const loan = run(harness.db, BANKER, 'loan.create', {
      borrowerCompanyId: dealRow(harness.db, deal.id).company_id,
      dealId: deal.id,
      product: 'term_loan',
      originalAmountCents: 100_000,
      loanNumber: 'LN-4242',
      status: 'booked',
    });
    const response = await client(harness, BANKER).get('/search?q=LN-4242');
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), `/loans/${loan.id}`);
  } finally {
    harness.server.close();
  }
});

test('lists open on Mine for bankers, All for others, and remember the last choice', async () => {
  const harness = await start();
  try {
    makeDeal(harness.db, 'Mine Deal');
    makeDeal(harness.db, 'Theirs Deal', 'Theirs Co', MANAGER);
    const banker = client(harness, BANKER);
    let list = await (await banker.get('/deals')).text();
    assert.match(list, /Mine Deal/);
    assert.doesNotMatch(list, /Theirs Deal/);
    list = await (await banker.get('/deals?owner=')).text();
    assert.match(list, /Theirs Deal/);
    list = await (await banker.get('/deals')).text();
    assert.doesNotMatch(list, /Theirs Deal/);
    list = await (await banker.get('/deals?owner=&remember=1')).text();
    assert.match(list, /Theirs Deal/);
    assert.equal(savedListOwners(harness.db, BANKER.id).deals, '');
    list = await (await banker.get('/deals')).text();
    assert.match(list, /Theirs Deal/);
    const manager = await (await client(harness, MANAGER).get('/deals')).text();
    assert.match(manager, /Mine Deal/);
    const analyst = await (await client(harness, ANALYST).get('/deals')).text();
    assert.match(analyst, /Theirs Deal/);
    for (const path of ['/loans', '/key-dates', '/boards/commercial']) {
      assert.equal((await banker.get(path)).status, 200);
      const param = path === '/loans' ? 'officer' : 'owner';
      assert.equal((await banker.get(`${path}?${param}=&remember=1`)).status, 200);
    }
    assert.deepEqual(Object.keys(savedListOwners(harness.db, BANKER.id)).sort(), [
      'boards',
      'deals',
      'key-dates',
      'loans',
    ]);
  } finally {
    harness.server.close();
  }
});

test('user.setListOwner is for the signed-in person only and rejects unknown lists', () => {
  const db = freshDatabase();
  run(db, BANKER, 'user.setListOwner', { list: 'deals', owner: 'mine' });
  run(db, ANALYST, 'user.setListOwner', { list: 'loans', owner: '' });
  assert.deepEqual(savedListOwners(db, BANKER.id), { deals: 'mine' });
  assert.deepEqual(savedListOwners(db, OTHER_BANKER.id), {});
  assert.equal(
    statusOf(() => run(db, BANKER, 'user.setListOwner', { list: 'tasks', owner: 'mine' })),
    400,
  );
});

test('Win and Lose open a confirmation; only its form closes the deal', async () => {
  const harness = await start();
  try {
    const deal = makeDeal(harness.db, 'Closer');
    const banker = client(harness, BANKER);
    const win = await (await banker.get(`/deals/${deal.id}/win`)).text();
    assert.match(win, /name="closedAmountDollars"[^>]*value="1000.00"/);
    assert.match(win, /name="closedOn"/);
    assert.equal(dealRow(harness.db, deal.id).status, 'open');
    const dealPage = await (await banker.get(`/deals/${deal.id}`)).text();
    assert.match(dealPage, /href="\/deals\/[^"]+\/win"/);
    assert.doesNotMatch(dealPage, /action="\/deals\/[^"]+\/win"/);
    const lose = await (await banker.get(`/deals/${deal.id}/lose`)).text();
    assert.match(lose, /name="lostReason"/);
    assert.equal((await client(harness, ANALYST).get(`/deals/${deal.id}/win`)).status, 403);
    const posted = await banker.post(`/deals/${deal.id}/win`, {
      closedAmountDollars: '900.00',
      closedOn: '2026-12-01',
      expectedVersion: '1',
    });
    assert.equal(posted.status, 303);
    const row = dealRow(harness.db, deal.id);
    assert.equal(row.status, 'won');
    assert.equal(row.closed_amount_cents, 90_000);
    assert.equal((await banker.get(`/deals/${deal.id}/win`)).status, 409);
  } finally {
    harness.server.close();
  }
});

test('the board links Win and Lose to the confirmation and a hidden deal answers 404', async () => {
  const world = buildTeams();
  const harness = await start(world.db);
  try {
    const north = client(harness, world.actors.northBanker);
    const board = await (await north.get('/boards/commercial?owner=')).text();
    assert.match(board, new RegExp(`/deals/${world.deals.north}/win\\?returnTo=`));
    assert.doesNotMatch(board, new RegExp(world.deals.east));
    assert.equal((await north.get(`/deals/${world.deals.east}/win`)).status, 404);
    assert.equal((await north.get(`/deals/${world.deals.east}/lose`)).status, 404);
  } finally {
    harness.server.close();
  }
});

test('Done on Today leaves an Undo for one view that reopens the task', async () => {
  const harness = await start();
  try {
    const task = run(harness.db, BANKER, 'task.create', { title: 'Call the bakery' });
    const banker = client(harness, BANKER);
    const done = await banker.post(`/tasks/${task.id}/complete`, {
      expectedVersion: '1',
      _page: '/',
    });
    assert.equal(done.headers.get('location'), `/?done=${task.id}`);
    const today = await (await banker.get(`/?done=${task.id}`)).text();
    assert.match(today, /Done: Call the bakery/);
    assert.match(today, new RegExp(`action="/tasks/${task.id}/reopen"`));
    assert.doesNotMatch(await (await banker.get('/')).text(), /Done: Call the bakery/);
    const undone = await banker.post(`/tasks/${task.id}/reopen`, {
      expectedVersion: '2',
      _page: `/?done=${task.id}`,
    });
    assert.equal(undone.headers.get('location'), '/');
    const row = harness.db.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id);
    assert.equal(row?.status, 'open');
    const other = await (await client(harness, OTHER_BANKER).get(`/?done=${task.id}`)).text();
    assert.doesNotMatch(other, /Done: Call the bakery/);
  } finally {
    harness.server.close();
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { dealRequests, outstandingItemsText, tallyOf } from '../src/domain/deal-requests.ts';
import { count, run, statusOf } from './helpers.ts';
import { close, connect, get, signIn, start } from './files-harness.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const SBA = [
  'Business tax returns, last 3 years',
  'Personal tax returns, each guarantor',
  'Personal financial statement (SBA 413)',
];

function sbaDeal() {
  const teams = buildTeams();
  teams.db.prepare("UPDATE deals SET product = 'sba_7a' WHERE id = ?").run(teams.deals.north);
  return teams;
}

test('three starter items, one received: 2 of 3 outstanding, and the merge field lists the two', () => {
  const { db, actors, deals } = sbaDeal();
  const banker = actors.northBanker;
  run(db, banker, 'dealRequest.add', { dealId: deals.north, labels: SBA });
  const rows = dealRequests(db, deals.north);
  assert.equal(rows.length, 3);
  run(db, banker, 'dealRequest.receive', { id: rows[0]!.id, receivedOn: '2026-12-10' }, 1);
  assert.deepEqual(tallyOf(dealRequests(db, deals.north)), { outstanding: 2, total: 3 });
  assert.equal(outstandingItemsText(db, deals.north), `- ${SBA[1]}\n- ${SBA[2]}`);
  // An outstanding name is not doubled; waived items count toward neither figure.
  assert.equal(
    statusOf(() => run(db, banker, 'dealRequest.add', { dealId: deals.north, labels: [SBA[1]] })),
    409,
  );
  run(db, banker, 'dealRequest.waive', { id: rows[2]!.id }, 1);
  assert.deepEqual(tallyOf(dealRequests(db, deals.north)), { outstanding: 1, total: 2 });
  run(db, banker, 'dealRequest.reopen', { id: rows[0]!.id }, 2);
  assert.equal(dealRequests(db, deals.north)[0]!.received_on, null);
  run(db, banker, 'dealRequest.remove', { id: rows[1]!.id }, 1);
  assert.equal(count(db, 'deal_requests'), 2);
  assert.equal(
    statusOf(() =>
      run(db, actors.northAnalyst, 'dealRequest.add', { dealId: deals.north, labels: ['x'] }),
    ),
    403,
  );
});

test('the deal page shows the tally and the starter list; My pipeline counts outstanding items', async () => {
  const { db, actors, deals } = sbaDeal();
  run(db, actors.northBanker, 'dealRequest.add', { dealId: deals.north, labels: [SBA[0]] });
  const deal = `/deals/${deals.north}`;
  const pages = await crawl(db, actors.northBanker, [deal, '/pipeline']);
  assert.match(pages[deal]!.text, /1 of 1 outstanding/);
  assert.match(pages[deal]!.text, /Starter list for this product/);
  assert.match(pages[deal]!.text, /value="Personal tax returns, each guarantor"/);
  assert.doesNotMatch(pages[deal]!.text, /type="checkbox" name="labels" value="Business tax/);
  assert.match(pages['/pipeline']!.text, /1 outstanding item\b/);
});

test("another team's requests reach no page, count or merge value", async () => {
  const { db, actors, deals } = sbaDeal();
  run(db, actors.eastBanker, 'dealRequest.add', {
    dealId: deals.east,
    labels: ['Walled rent roll'],
  });
  const paths = [`/deals/${deals.east}`, '/pipeline?owner=team', '/', `/deals/${deals.north}`];
  const pages = await crawl(db, actors.northManager, paths);
  for (const path of paths) {
    assert.doesNotMatch(pages[path]!.text, /Walled rent roll/, path);
  }
  assert.equal(pages[`/deals/${deals.east}`]!.status, 404);
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'dealRequest.add', { dealId: deals.east, labels: ['x'] }),
    ),
    404,
  );
});

function actorOf(db: import('node:sqlite').DatabaseSync, email: string): Actor {
  const row = db.prepare('SELECT id, display_name FROM users WHERE email = ?').get(email) as {
    id: string;
    display_name: string;
  };
  return { id: row.id, name: row.display_name, role: 'banker' };
}

test('Compose prefills the outstanding items and sends nothing until Send', async () => {
  const harness = await start();
  try {
    const priya = await signIn(harness, 'priya');
    await connect(harness, priya);
    const actor = actorOf(harness.db, priya.email);
    const deal = harness.db
      .prepare(
        `SELECT d.id FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
         WHERE d.owner_id = ? AND d.status = 'open' AND p.kind = 'product' AND p.referral_out = 0
         ORDER BY d.name LIMIT 1`,
      )
      .get(actor.id) as { id: string };
    run(harness.db, actor, 'dealRequest.add', { dealId: deal.id, labels: ['Year-end CPA review'] });
    const sent = count(harness.db, 'mail_messages');
    const page = await (await get(harness, priya, `/deals/${deal.id}`)).text();
    assert.match(page, /Email the outstanding items/);
    const compose = await get(harness, priya, `/deals/${deal.id}/email?prefill=requests`);
    const text = await compose.text();
    assert.equal(compose.status, 200);
    assert.match(text, /Documents still needed for/);
    assert.match(text, /- Year-end CPA review/);
    assert.equal(count(harness.db, 'mail_messages'), sent, 'opening compose sends nothing');
  } finally {
    await close(harness);
  }
});

test('a Do not email primary contact gets no outstanding-items email, prefilled or sent', async () => {
  const harness = await start();
  try {
    const priya = await signIn(harness, 'priya');
    await connect(harness, priya);
    const actor = actorOf(harness.db, priya.email);
    const deal = harness.db
      .prepare(
        `SELECT d.id, d.primary_contact_id AS contact FROM deals d
         JOIN pipelines p ON p.id = d.pipeline_id
         WHERE d.owner_id = ? AND d.status = 'open' AND p.kind = 'product'
           AND d.primary_contact_id IS NOT NULL
         ORDER BY d.name LIMIT 1`,
      )
      .get(actor.id) as { id: string; contact: string };
    run(harness.db, actor, 'dealRequest.add', { dealId: deal.id, labels: ['Rent roll'] });
    const contact = harness.db
      .prepare('SELECT version FROM contacts WHERE id = ?')
      .get(deal.contact) as { version: number };
    run(harness.db, actor, 'contact.setDoNotEmail', { id: deal.contact }, contact.version);
    const page = await (await get(harness, priya, `/deals/${deal.id}`)).text();
    assert.doesNotMatch(page, /Email the outstanding items/);
    assert.match(page, /is marked Do not email\. Ask for these another way\./);
    const compose = await (
      await get(harness, priya, `/deals/${deal.id}/email?prefill=requests`)
    ).text();
    assert.match(compose, /- Rent roll/);
    assert.match(compose, /name="to"[^>]*value=""/);
  } finally {
    await close(harness);
  }
});

import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { companyPanels } from '../src/http/pages/panels.ts';
import { addCompany, dealRow, pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';
import type { Actor } from '../src/auth/actor.ts';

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

function makeDeal(db: DatabaseSync, name: string, extra: Record<string, unknown> = {}) {
  return run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name,
    requestedAmountCents: 100_000,
    ...extra,
  });
}

test('the deals list defaults to open deals, filters, and totals the amount', async () => {
  const harness = await start();
  try {
    makeDeal(harness.db, 'Alpha');
    makeDeal(harness.db, 'Bravo', { ownerId: null, requestedAmountCents: 250_000 });
    const won = makeDeal(harness.db, 'Charlie');
    run(harness.db, BANKER, 'deal.win', { id: won.id }, 1);
    const web = client(harness, ANALYST);
    const open = await (await web.get('/deals')).text();
    assert.match(open, /Alpha/);
    assert.match(open, /Bravo/);
    assert.doesNotMatch(open, /Charlie/);
    assert.match(open, /\$3,500(?!\.)/);
    assert.match(open, /Unassigned/);
    assert.doesNotMatch(open, /New deal/);
    const unassigned = await (await web.get('/deals?owner=unassigned')).text();
    assert.doesNotMatch(unassigned, /Alpha/);
    assert.match(unassigned, /Bravo/);
    const mine = (
      await (await client(harness, BANKER).get('/deals?owner=mine&status=all')).text()
    ).replace(/<datalist[\s\S]*?<\/datalist>/, '');
    assert.match(mine, /Charlie/);
    assert.doesNotMatch(mine, /Bravo/);
    const search = await (await web.get('/deals?q=alp&owner=')).text();
    assert.doesNotMatch(search, /Bravo/);
    const csv = await web.get('/deals.csv?status=all');
    assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
    const text = await csv.text();
    assert.match(text, /^Deal,Company,Pipeline,Stage,Status,Amount,Owner,Expected close/);
    assert.match(text, /Charlie,Charlie Co,Commercial lending,Booked,won,1000\.00,Test Banker,/);
  } finally {
    harness.server.close();
  }
});

test('a new deal form preselects the company and creates the deal', async () => {
  const harness = await start();
  try {
    const companyId = addCompany(harness.db, 'Preselected Inc');
    const web = client(harness, BANKER);
    const form = await (await web.get(`/deals/new?companyId=${companyId}`)).text();
    assert.match(form, /name="companyId"[^>]*value="Preselected Inc"/);
    assert.equal((await client(harness, ANALYST).get('/deals/new')).status, 403);
    const created = await web.post('/deals', {
      companyId,
      pipelineId: pipelineId(harness.db, 'sba'),
      product: 'sba_7a',
      requestedAmountDollars: '125,000.50',
      ownerId: '',
    });
    assert.equal(created.status, 303);
    const location = created.headers.get('location') ?? '';
    const row = dealRow(harness.db, location.split('/').at(-1) ?? '');
    assert.equal(row.requested_amount_cents, 12_500_050);
    assert.equal(row.name, 'Preselected Inc SBA 7(a)');
    assert.equal(row.owner_id, null);
    assert.equal((await client(harness, ANALYST).post('/deals', {})).status, 403);
  } finally {
    harness.server.close();
  }
});

test('the deal page shows the summary, history and actions; analysts get no forms', async () => {
  const harness = await start();
  try {
    const deal = makeDeal(harness.db, 'Delta', { requestedAmountCents: 200_000 });
    const pipeline = pipelineId(harness.db);
    run(
      harness.db,
      BANKER,
      'deal.move',
      { id: deal.id, stageId: stageId(harness.db, pipeline, 'application') },
      1,
    );
    const page = await (await client(harness, BANKER).get(`/deals/${deal.id}?show=all`)).text();
    assert.match(page, /Application \(stage 3 of 6\)/);
    assert.match(page, /\$2,000(?!\.)/);
    assert.match(page, /\$800(?!\.)/);
    assert.match(page, /Moved from Lead to Application/);
    assert.match(page, /Created in Lead/);
    assert.match(page, /href="\/deals\/[^"]+\/win"/);
    assert.doesNotMatch(page, /action="\/deals\/[^"]+\/reopen"/);
    const readOnly = await (await client(harness, ANALYST).get(`/deals/${deal.id}`)).text();
    assert.doesNotMatch(readOnly, /\/win"/);
    assert.equal((await client(harness, BANKER).get('/deals/missing')).status, 404);
  } finally {
    harness.server.close();
  }
});

test('stage actions post through the commands; reopen is refused to bankers', async () => {
  const harness = await start();
  try {
    const deal = makeDeal(harness.db, 'Echo');
    const banker = client(harness, BANKER);
    const pipeline = pipelineId(harness.db);
    const discovery = stageId(harness.db, pipeline, 'discovery');
    const moved = await banker.post(`/deals/${deal.id}/move`, {
      stageId: discovery,
      expectedVersion: '1',
    });
    assert.equal(moved.status, 303);
    assert.equal(dealRow(harness.db, deal.id).stage_id, discovery);
    const lost = await banker.post(`/deals/${deal.id}/lose`, {
      lostReason: 'withdrew',
      expectedVersion: '2',
    });
    assert.equal(lost.status, 303);
    assert.equal(dealRow(harness.db, deal.id).status, 'lost');
    const closedPage = await (await banker.get(`/deals/${deal.id}?show=all`)).text();
    assert.match(closedPage, /Withdrew/);
    assert.match(closedPage, /Marked lost/);
    assert.doesNotMatch(closedPage, /\/reopen"/);
    const refused = await banker.post(`/deals/${deal.id}/reopen`, {
      stageId: discovery,
      expectedVersion: '3',
    });
    assert.equal(refused.status, 403);
    const manager = client(harness, MANAGER);
    assert.match(await (await manager.get(`/deals/${deal.id}`)).text(), /\/reopen"/);
    const reopened = await manager.post(`/deals/${deal.id}/reopen`, {
      stageId: discovery,
      expectedVersion: '3',
    });
    assert.equal(reopened.status, 303);
    assert.equal(dealRow(harness.db, deal.id).status, 'open');
  } finally {
    harness.server.close();
  }
});

test('the company deals panel lists open deals first; New deal is left to the action bar', () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Panel Co');
  const input = { companyId, pipelineId: pipelineId(db), product: 'term_loan' };
  const first = run(db, BANKER, 'deal.create', { ...input, name: 'Closed one' });
  run(db, BANKER, 'deal.lose', { id: first.id, lostReason: 'other' }, 1);
  run(db, BANKER, 'deal.create', { ...input, name: 'Open one' });
  const panel = companyPanels.map((draw) => draw(db, BANKER, companyId).toString()).join('');
  assert.ok(panel.indexOf('Open one') < panel.indexOf('Closed one'));
  assert.doesNotMatch(panel, new RegExp(`/deals/new\\?companyId=${companyId}`));
  const readOnly = companyPanels.map((draw) => draw(db, ANALYST, companyId).toString()).join('');
  assert.doesNotMatch(readOnly, /New deal/);
});

test("managers read the pipelines page; an admin's forms run the stage commands", async () => {
  const harness = await start();
  try {
    const pipeline = pipelineId(harness.db);
    assert.equal((await client(harness, BANKER).get('/admin/pipelines')).status, 403);
    const listing = await client(harness, MANAGER).get('/admin/pipelines');
    assert.equal(listing.status, 200);
    assert.match(await listing.text(), /Underwriting/);
    const manager = client(harness, ADMIN);
    const added = await manager.post(`/admin/pipelines/${pipeline}/stages`, {
      name: 'Committee',
      defaultProbabilityPercent: '60',
    });
    assert.equal(added.status, 303);
    const row = harness.db
      .prepare(
        "SELECT id, default_probability_bps AS bps FROM pipeline_stages WHERE key = 'committee'",
      )
      .get() as { id: string; bps: number };
    assert.equal(row.bps, 6000);
    const deal = makeDeal(harness.db, 'Foxtrot');
    run(harness.db, BANKER, 'deal.move', { id: deal.id, stageId: row.id }, 1);
    const blocked = await manager.post(`/admin/pipelines/stages/${row.id}/archive`, {
      expectedVersion: '1',
    });
    assert.equal(blocked.status, 409);
    const moved = await manager.post(`/admin/pipelines/stages/${row.id}/move`, {
      direction: 'up',
      expectedVersion: '1',
    });
    assert.equal(moved.status, 303);
  } finally {
    harness.server.close();
  }
});

function dealWithStage(harness: Harness, name: string, stageKey?: string) {
  const deal = makeDeal(harness.db, name);
  if (!stageKey) {
    return deal;
  }
  const target = stageId(harness.db, pipelineId(harness.db), stageKey);
  return run(harness.db, BANKER, 'deal.move', { id: deal.id, stageId: target }, deal.version);
}

test('the next-stage button posts the next open stage and moves the deal one stage', async () => {
  const harness = await start();
  try {
    const deal = dealWithStage(harness, 'Next one');
    const banker = client(harness, BANKER);
    const discovery = stageId(harness.db, pipelineId(harness.db), 'discovery');
    const page = await (await banker.get(`/deals/${deal.id}`)).text();
    assert.match(
      page,
      new RegExp(`name="stageId" value="${discovery}"[\\s\\S]*?Move to Discovery`),
    );
    const moved = await banker.post(`/deals/${deal.id}/move`, {
      stageId: discovery,
      expectedVersion: String(deal.version),
    });
    assert.equal(moved.status, 303);
    assert.equal(dealRow(harness.db, deal.id).stage_id, discovery);
    const after = await (await banker.get(`/deals/${deal.id}`)).text();
    assert.match(after, /Move to Application/);
  } finally {
    harness.server.close();
  }
});

test('on the last open stage there is no next button, Win is primary and the select keeps the stage', async () => {
  const harness = await start();
  try {
    const deal = dealWithStage(harness, 'Last one', 'closing');
    const closing = stageId(harness.db, pipelineId(harness.db), 'closing');
    const page = await (await client(harness, BANKER).get(`/deals/${deal.id}`)).text();
    assert.doesNotMatch(page, /Move to /);
    assert.match(page, /<a class="button small primary" href="[^"]+\/win"\s*>Win<\/a/);
    assert.match(page, new RegExp(`<option value="${closing}" selected`));
    assert.doesNotMatch(page, /<option value="[^"]+" selected[^>]*>Lead</);
  } finally {
    harness.server.close();
  }
});

test('Win is secondary mid-pipeline; closed deals show the outcome', async () => {
  const harness = await start();
  try {
    const deal = dealWithStage(harness, 'Mid one', 'application');
    const banker = client(harness, BANKER);
    const page = await (await banker.get(`/deals/${deal.id}`)).text();
    assert.match(page, /<a class="button small" href="[^"]+\/win"\s*>Win<\/a/);
    assert.match(page, /Move to Underwriting/);
    await banker.post(`/deals/${deal.id}/win`, { expectedVersion: String(deal.version) });
    assert.equal(dealRow(harness.db, deal.id).status, 'won');
    const closed = await (await banker.get(`/deals/${deal.id}`)).text();
    assert.match(closed, /deal-outcome">Won/);
    assert.doesNotMatch(closed, /Move to /);
  } finally {
    harness.server.close();
  }
});

test('empty people, task and referral panels render as one-line rows', async () => {
  const harness = await start();
  try {
    const deal = dealWithStage(harness, 'Quiet one');
    const banker = client(harness, BANKER);
    const page = await (await banker.get(`/deals/${deal.id}`)).text();
    assert.match(page, /empty-row[^]*Nobody is on this deal yet/);
    assert.match(page, /empty-row[^]*No open tasks/);
    assert.match(page, /empty-row[^]*No referral source[^]*Set referral source/);
    assert.doesNotMatch(page, /<h2>People on this deal/);
    assert.doesNotMatch(page, /<h2>Referral source/);
    assert.doesNotMatch(page, /table-empty/);
    const summary = page.indexOf('<h2>Summary');
    const timeline = page.indexOf('<h2>Timeline');
    assert.ok(page.indexOf('record-bar') < summary && summary < timeline);
    const company = (dealRow(harness.db, deal.id) as { company_id: string }).company_id;
    const companyPage = await (await banker.get(`/companies/${company}`)).text();
    assert.match(companyPage, /empty-row[^]*No open tasks/);
    assert.ok(companyPage.indexOf('<h2>Summary') < companyPage.indexOf('<h2>Timeline'));
    assert.ok(companyPage.indexOf('<h2>Timeline') < companyPage.indexOf('No people recorded yet'));
  } finally {
    harness.server.close();
  }
});

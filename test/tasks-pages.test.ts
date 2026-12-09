import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { createApp } from '../src/http/app.ts';
import {
  companyPanels,
  contactPanels,
  dealPanels,
  loanPanels,
  todaySections,
} from '../src/http/pages/panels.ts';
import { dealsAttentionSection, teamPipelineSection } from '../src/http/pages/today-deals.ts';
import { myTasksSection, statTilesSection } from '../src/http/pages/today-sections.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run } from './helpers.ts';
import { addCompany, addContact } from './loan-fixtures.ts';

const TODAY = '2026-12-09';

function dealFor(db: DatabaseSync, companyId: string, name: string, ownerId: string | null) {
  const pipeline = db.prepare('SELECT id FROM pipelines WHERE key = ?').get('commercial') as {
    id: string;
  };
  const made = run(db, BANKER, 'deal.create', {
    companyId,
    pipelineId: pipeline.id,
    product: 'term_loan',
    name,
    requestedAmountCents: 100_000_00,
    ownerId,
  });
  return made.id;
}

function task(db: DatabaseSync, actor: Actor, title: string, input: Record<string, unknown> = {}) {
  return run(db, actor, 'task.create', { title, ...input }).id;
}

async function get(db: DatabaseSync, actor: Actor, path: string) {
  const token = createSession(db, actor.id);
  const server: Server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { cookie: `crm_session=${token}` },
    });
    return { status: response.status, body: await response.text() };
  } finally {
    server.close();
  }
}

function seed() {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme Fabrication');
  const deal = dealFor(db, company, 'Acme equipment', BANKER.id);
  return { db, company, deal };
}

test('the task pages list, filter, export and show tasks to every role', async () => {
  const { db, company, deal } = seed();
  const today = configuredToday();
  const late = task(db, BANKER, 'Send term sheet', { dueOn: addDays(today, -3), dealId: deal });
  task(db, OTHER_BANKER, 'Other banker chore', { dueOn: today });
  task(db, BANKER, 'Someday <b>idea</b>', { companyId: company });
  const mine = await get(db, BANKER, '/tasks');
  assert.equal(mine.status, 200);
  assert.match(mine.body, /Overdue \(1\)/);
  assert.match(mine.body, /3 days overdue/);
  assert.match(mine.body, /No date \(1\)/);
  assert.match(mine.body, /Acme equipment/);
  assert.match(mine.body, /Done<\/button>/);
  assert.doesNotMatch(mine.body, /Other banker chore/);
  assert.doesNotMatch(mine.body, /<b>idea/);
  const team = await get(db, ANALYST, '/tasks?tab=team');
  assert.match(team.body, /Other banker chore/);
  assert.doesNotMatch(team.body, /Done<\/button>/);
  assert.doesNotMatch((await get(db, BANKER, '/tasks?priority=high')).body, /Send term sheet/);
  const csv = await get(db, BANKER, '/tasks.csv?tab=team');
  assert.match(csv.body, /^Task,Type,Priority/);
  assert.match(csv.body, /Other banker chore/);
  const detail = await get(db, BANKER, `/tasks/${late}`);
  assert.equal(detail.status, 200);
  assert.match(detail.body, /Mark done/);
  assert.match(detail.body, /Reassign/);
  assert.doesNotMatch((await get(db, OTHER_BANKER, `/tasks/${late}`)).body, /Mark done/);
  assert.match((await get(db, MANAGER, `/tasks/${late}`)).body, /Mark done/);
  assert.equal((await get(db, BANKER, '/tasks/missing')).status, 404);
});

test('the new task page is open to analysts and prefills links', async () => {
  const { db, company, deal } = seed();
  const contact = addContact(db, 'Pat Baker');
  for (const actor of [BANKER, ANALYST]) {
    const page = await get(db, actor, '/tasks/new');
    assert.equal(page.status, 200);
  }
  const query = `?companyId=${company}&contactId=${contact}&dealId=${deal}`;
  const body = (await get(db, BANKER, `/tasks/new${query}`)).body;
  for (const id of [company, contact, deal]) {
    assert.match(body, new RegExp(`value="${id}"\\s+selected`));
  }
});

test('record panels list open tasks, a company includes its deals, and offer a quick add', () => {
  const { db, company, deal } = seed();
  const contact = addContact(db, 'Pat Baker');
  const loan = run(db, BANKER, 'loan.create', {
    borrowerCompanyId: company,
    product: 'term_loan',
    originalAmountCents: 100_000,
    status: 'booked',
  }).id;
  task(db, BANKER, 'Deal task', { dealId: deal });
  task(db, BANKER, 'Contact task', { contactId: contact });
  task(db, BANKER, 'Loan task', { loanId: loan });
  const finished = task(db, BANKER, 'Finished task', { companyId: company });
  run(db, BANKER, 'task.complete', { id: finished }, 1);
  const draw = (panels: typeof companyPanels, actor: Actor, id: string) =>
    panels.map((panel) => panel(db, actor, id).toString()).join('');
  const companyHtml = draw(companyPanels, BANKER, company);
  assert.match(companyHtml, /Open tasks/);
  assert.match(companyHtml, /Deal task/);
  assert.match(companyHtml, /Loan task/);
  assert.doesNotMatch(companyHtml, /Finished task|Contact task/);
  assert.match(companyHtml, /Add a task/);
  assert.match(draw(dealPanels, BANKER, deal), /Deal task/);
  assert.doesNotMatch(draw(dealPanels, BANKER, deal), /Loan task/);
  assert.match(draw(contactPanels, BANKER, contact), /Contact task/);
  assert.match(draw(loanPanels, BANKER, loan), /Loan task/);
  assert.match(draw(loanPanels, ANALYST, loan), /Add a task/);
  assert.doesNotMatch(draw(loanPanels, ANALYST, loan), /Done<\/button>/);
});

test('the Today tiles show the signed-in user figures', () => {
  const { db, company } = seed();
  const closing = dealFor(db, company, 'Closing deal', BANKER.id);
  dealFor(db, company, 'Their deal', OTHER_BANKER.id);
  db.prepare('UPDATE deals SET probability_bps = 5000 WHERE id = ?').run(closing);
  const won = dealFor(db, company, 'Won deal', BANKER.id);
  db.prepare(
    "UPDATE deals SET status = 'won', closed_on = ?, closed_amount_cents = 7500000 WHERE id = ?",
  ).run('2026-12-02', won);
  const lastMonth = dealFor(db, company, 'Won last month', BANKER.id);
  db.prepare(
    "UPDATE deals SET status = 'won', closed_on = ?, closed_amount_cents = 100 WHERE id = ?",
  ).run('2026-11-30', lastMonth);
  task(db, BANKER, 'Late', { dueOn: '2026-12-01' });
  task(db, BANKER, 'Now', { dueOn: TODAY });
  task(db, OTHER_BANKER, 'Not mine', { dueOn: '2026-12-01' });
  const tiles = statTilesSection(db, BANKER, TODAY).toString();
  assert.match(tiles, /Open deals[\s\S]*?<div class="value">2<\/div>/);
  assert.match(
    tiles,
    /Won this month[\s\S]*?<div class="value">1<\/div>[\s\S]*?\$75,000\.00 closed/,
  );
  assert.match(tiles, /Weighted pipeline[\s\S]*?\$?[\d,]+/);
  assert.match(tiles, /Overdue tasks[\s\S]*?<div class="value">1<\/div>/);
  assert.match(tiles, /Due today[\s\S]*?<div class="value">1<\/div>/);
  assert.match(tiles, /\$200,000/);
});

test('My tasks shows overdue and the next 7 days, at most 12, with Done buttons', () => {
  const { db } = seed();
  task(db, BANKER, 'Overdue one', { dueOn: '2026-12-01' });
  task(db, BANKER, 'In a week', { dueOn: '2026-12-16' });
  task(db, BANKER, 'Too far', { dueOn: '2026-12-17' });
  task(db, BANKER, 'Undated');
  task(db, OTHER_BANKER, 'Theirs', { dueOn: TODAY });
  const html = myTasksSection(db, BANKER, TODAY).toString();
  assert.match(html, /Overdue one/);
  assert.match(html, /In a week/);
  assert.doesNotMatch(html, /Too far|Undated|Theirs/);
  assert.match(html, /Done<\/button>/);
  for (let index = 0; index < 15; index += 1) {
    task(db, BANKER, `Bulk ${index}`, { dueOn: TODAY });
  }
  const crowded = myTasksSection(db, BANKER, TODAY).toString();
  assert.equal(crowded.match(/<li>/g)?.length, 12);
  assert.match(myTasksSection(db, ANALYST, TODAY).toString(), /Nothing is due/);
});

test('Deals needing attention gives each reason and skips healthy or others deals', () => {
  const { db, company } = seed();
  const stamp = (id: string, change: string, ...values: string[]) =>
    db.prepare(`UPDATE deals SET ${change} WHERE id = ?`).run(...values, id);
  const fresh = (name: string, owner = BANKER.id) => {
    const id = dealFor(db, company, name, owner);
    stamp(
      id,
      'stage_entered_at = ?, created_at = ?',
      '2026-12-05T00:00:00.000Z',
      '2026-12-05T00:00:00.000Z',
    );
    return id;
  };
  fresh('Healthy deal');
  stamp(fresh('Past close'), 'expected_close_on = ?', '2026-12-01');
  stamp(fresh('Soon close'), 'expected_close_on = ?', '2026-12-23');
  stamp(fresh('Far close'), 'expected_close_on = ?', '2026-12-24');
  const quiet = fresh('Quiet deal');
  stamp(quiet, 'created_at = ?', '2026-11-01T00:00:00.000Z');
  stamp(fresh('Stuck deal'), 'stage_entered_at = ?', '2026-10-01T00:00:00.000Z');
  stamp(fresh('Their past close', OTHER_BANKER.id), 'expected_close_on = ?', '2026-12-01');
  const active = fresh('Active deal');
  stamp(active, 'created_at = ?', '2026-11-01T00:00:00.000Z');
  run(db, BANKER, 'activity.log', {
    kind: 'note',
    subject: 'Spoke',
    dealId: active,
    occurredAt: '2026-12-07',
  });
  const html = dealsAttentionSection(db, BANKER, TODAY).toString();
  assert.match(html, /Past close[\s\S]*?Expected close 8 days ago/);
  assert.match(html, /Soon close[\s\S]*?Expected close in 14 days/);
  assert.match(html, /Quiet deal[\s\S]*?No activity yet/);
  assert.match(html, /Stuck deal[\s\S]*?In stage 69 days/);
  assert.doesNotMatch(html, /Healthy deal|Far close|Their past close|Active deal/);
  assert.equal(dealsAttentionSection(db, ANALYST, TODAY), '');
});

test('Team pipeline is for managers only and links Unassigned', () => {
  const { db, company } = seed();
  dealFor(db, company, 'Orphan deal', null);
  dealFor(db, company, 'Other deal', OTHER_BANKER.id);
  assert.equal(teamPipelineSection(db, BANKER), '');
  assert.equal(teamPipelineSection(db, ANALYST), '');
  const html = teamPipelineSection(db, MANAGER).toString();
  assert.match(html, /Team pipeline/);
  assert.match(html, /href="\/deals\?owner=unassigned">Unassigned/);
  assert.match(html, /Other Banker/);
  assert.match(html, /Test Banker/);
});

test('Today registers the sections in order, with the badge and manager section by role', async () => {
  const { db } = seed();
  assert.equal(todaySections.length, 5);
  task(db, BANKER, 'Overdue chore', { dueOn: addDays(configuredToday(), -2) });
  const banker = await get(db, BANKER, '/');
  assert.equal(banker.status, 200);
  assert.match(banker.body, /Overdue chore/);
  assert.match(banker.body, /class="badge">1</);
  assert.ok(banker.body.indexOf('Open deals') < banker.body.indexOf('My tasks'));
  assert.doesNotMatch(banker.body, /Team pipeline/);
  assert.match((await get(db, MANAGER, '/')).body, /Team pipeline/);
  assert.doesNotMatch((await get(db, OTHER_BANKER, '/')).body, /Overdue chore|class="badge"/);
});

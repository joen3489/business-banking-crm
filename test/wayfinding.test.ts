import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { html } from '../src/http/html.ts';
import { listFor } from '../src/http/pages.ts';
import { breadcrumb, recordTitle } from '../src/http/pages/record-layout.ts';
import type { Harness } from './files-harness.ts';
import { close, get, signIn, start } from './files-harness.ts';

function row<T>(harness: Harness, sql: string, ...params: string[]): T {
  return harness.db.prepare(sql).get(...params) as T;
}

/** The page's own content, without the shell (whose badge counts and search box vary). */
function mainOf(text: string): string {
  return text.slice(text.indexOf('<main'), text.indexOf('</main>'));
}

function crumbOf(text: string): string {
  const found = /<nav class="breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(text);
  return found?.[1] ?? '';
}

function titleOf(text: string): string {
  return /<title>([^<]*)<\/title>/.exec(text)?.[1] ?? '';
}

/** Priya's company with a deal of her own and a Special Assets deal behind the wall. */
function amberlight(harness: Harness) {
  const company = row<{ id: string }>(
    harness,
    "SELECT id FROM companies WHERE legal_name = 'Amberlight Property Partners'",
  );
  const deal = (owner: string) =>
    row<{ id: string; name: string }>(
      harness,
      `SELECT d.id, d.name FROM deals d JOIN users u ON u.id = d.owner_id
       WHERE d.company_id = ? AND u.display_name = ?`,
      company.id,
      owner,
    );
  return { companyId: company.id, mine: deal('Priya Nair'), walled: deal('Omar Haddad') };
}

test('breadcrumb draws an optional middle level and escapes every part', () => {
  const plain = breadcrumb('Deals', '/deals', 'Term <loan>').value;
  assert.match(
    plain,
    /<a href="\/deals">Deals<\/a> \/ <span aria-current="page">Term &lt;loan&gt;/,
  );
  const middle = breadcrumb('Companies', '/companies', 'Term loan', {
    label: 'A & B "Co"',
    href: '/companies/x',
  }).value;
  assert.match(
    middle,
    /Companies<\/a> \/ <a href="\/companies\/x">A &amp; B &quot;Co&quot;<\/a> \//,
  );
  assert.equal(
    breadcrumb('Deals', '/deals', 'X', null).value,
    plain.replace('Term &lt;loan&gt;', 'X'),
  );
  assert.equal(recordTitle('Deal', 'Riverside expansion'), 'Deal · Riverside expansion');
  assert.ok(html`${recordTitle('Deal', '<b>')}`.value.includes('&lt;b&gt;'));
});

test('a missing page is sent back to the list its address belongs to', () => {
  assert.deepEqual(listFor('/deals/123'), { href: '/deals', label: 'Deals' });
  assert.deepEqual(listFor('/admin/sequences/9'), {
    href: '/admin/sequences',
    label: 'Shared sequences',
  });
  assert.deepEqual(listFor('/referral-sources/1/edit'), {
    href: '/referral-sources',
    label: 'Referral sources',
  });
  assert.deepEqual(listFor('/dealsx/1'), { href: '/', label: 'Today' });
  assert.deepEqual(listFor('/nowhere'), { href: '/', label: 'Today' });
});

test("a banker's shared sequence leads back to her own Sequences page, a manager's to the shared list", async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const marcus = await signIn(harness, 'marcus');
  const shared = row<{ id: string }>(
    harness,
    "SELECT id FROM sequences WHERE scope = 'shared' AND archived_at IS NULL ORDER BY name LIMIT 1",
  );
  const banker = await get(harness, priya, `/sequences/${shared.id}`);
  assert.equal(banker.status, 200);
  const bankerCrumb = crumbOf(await banker.text());
  assert.match(bankerCrumb, /<a href="\/sequences">Sequences<\/a>/);
  assert.doesNotMatch(bankerCrumb, /admin/);
  const manager = crumbOf(await (await get(harness, marcus, `/sequences/${shared.id}`)).text());
  assert.match(manager, /<a href="\/admin\/sequences">Shared sequences<\/a>/);
});

test('a deal names its company as the middle crumb and its kind in the title', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const { companyId, mine } = amberlight(harness);
  const text = await (await get(harness, priya, `/deals/${mine.id}`)).text();
  const crumb = crumbOf(text);
  assert.match(crumb, /<a href="\/companies">Companies<\/a>/);
  assert.ok(crumb.includes(`href="/companies/${companyId}">Amberlight Property Partners</a>`));
  assert.match(titleOf(text), /^Deal · /);
  const company = await (await get(harness, priya, `/companies/${companyId}`)).text();
  assert.equal(titleOf(company), 'Company · Amberlight Property Partners · Business CRM');
});

test('sight: a task tied to another team’s deal never names or links that deal in its crumb', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const { companyId, walled } = amberlight(harness);
  harness.db
    .prepare("UPDATE deals SET name = 'Workout of the hidden kind' WHERE id = ?")
    .run(walled.id);
  walled.name = 'Workout of the hidden kind';
  const task = row<{ id: string; unit_id: string }>(
    harness,
    `SELECT t.id, t.unit_id FROM tasks t JOIN users u ON u.id = t.owner_id
     WHERE u.display_name = 'Priya Nair' AND t.status = 'open' ORDER BY t.id LIMIT 1`,
  );
  harness.db
    .prepare(
      'UPDATE tasks SET deal_id = ?, loan_id = NULL, contact_id = NULL, company_id = ? WHERE id = ?',
    )
    .run(walled.id, companyId, task.id);
  harness.db.prepare('UPDATE tasks SET unit_id = ? WHERE id = ?').run(task.unit_id, task.id);
  const response = await get(harness, priya, `/tasks/${task.id}`);
  assert.equal(response.status, 200);
  const text = await response.text();
  const crumb = crumbOf(text);
  assert.ok(!text.includes(walled.name), 'the walled deal is named');
  assert.ok(!text.includes(walled.id), 'the walled deal is linked');
  assert.ok(crumb.includes(`href="/companies/${companyId}"`), 'the shared company leads back');
  assert.match(titleOf(text), /^Task · /);
});

test('sight: the 404 for a walled deal reads exactly like the one for a missing deal', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const { walled } = amberlight(harness);
  const hidden = await get(harness, priya, `/deals/${walled.id}`);
  const missing = await get(harness, priya, `/deals/${randomUUID()}`);
  assert.equal(hidden.status, 404);
  assert.equal(missing.status, 404);
  const hiddenText = await hidden.text();
  const body = mainOf(hiddenText);
  assert.equal(body, mainOf(await missing.text()));
  assert.equal(titleOf(hiddenText), 'Deal not found · Business CRM');
  assert.match(body, /archived/);
  assert.match(body, /merged/);
  assert.match(body, /another team/);
  assert.match(body, /mistyped/);
  assert.match(body, /<a class="button primary" href="\/deals">Go to Deals<\/a>/);
  assert.match(body, /href="\/search">Search<\/a>/);
  assert.ok(!body.includes(walled.name));
});

test('403 names the role to ask, never a person', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const lena = await signIn(harness, 'lena');
  const managerOnly = await get(harness, priya, '/admin/sequences');
  assert.equal(managerOnly.status, 403);
  const managerText = mainOf(await managerOnly.text());
  assert.match(managerText, /Only managers and admins can open this page\. Ask your manager/);
  const adminOnly = mainOf(await (await get(harness, priya, '/admin/holidays')).text());
  assert.match(adminOnly, /Only admins can open this page\. Ask an admin/);
  const writerOnly = await get(harness, lena, '/activities/new');
  assert.equal(writerOnly.status, 403);
  assert.match(
    mainOf(await writerOnly.text()),
    /Bankers, managers and admins can make changes here/,
  );
  for (const text of [managerText, adminOnly]) {
    assert.doesNotMatch(text, /Marcus|Dana|Omar|Oyelaran|Whitlock/);
  }
});

const NEW_FORMS: readonly (readonly [string, string])[] = [
  ['/companies/new', '/companies'],
  ['/contacts/new', '/contacts'],
  ['/tasks/new', '/tasks'],
  ['/activities/new', '/activities'],
  ['/relationships/new', '/companies'],
  ['/deals/new', '/deals'],
  ['/loans/new', '/loans'],
  ['/referral-sources/new', '/referral-sources'],
  ['/cards/new', '/contacts'],
];

test('every new-record form has a crumb and a Cancel that goes back to a safe page or its list', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const { companyId } = amberlight(harness);
  const back = `/companies/${companyId}`;
  for (const [path, list] of NEW_FORMS) {
    const plain = mainOf(await (await get(harness, priya, path)).text());
    assert.match(crumbOf(plain), /<a href="\//, `${path} has no crumb`);
    assert.ok(
      plain.includes(`<a class="button tertiary" href="${list}">Cancel</a>`),
      `${path} lacks Cancel`,
    );
    const sent = mainOf(
      await (await get(harness, priya, `${path}?returnTo=${encodeURIComponent(back)}`)).text(),
    );
    assert.ok(sent.includes(`href="${back}">Cancel</a>`), `${path} ignores returnTo`);
    const outside = mainOf(
      await (await get(harness, priya, `${path}?returnTo=//evil.example/x`)).text(),
    );
    assert.ok(outside.includes(`href="${list}">Cancel</a>`), `${path} follows an outside returnTo`);
  }
});

test('prospect lists, prep sheets and reports carry crumbs back to their lists', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const { companyId } = amberlight(harness);
  const list = row<{ id: string }>(
    harness,
    `SELECT p.id FROM prospect_lists p JOIN users u ON u.id = p.owner_user_id
     WHERE u.display_name = 'Priya Nair' LIMIT 1`,
  );
  const prospect = await (await get(harness, priya, `/prospecting/${list.id}`)).text();
  assert.match(crumbOf(prospect), /<a href="\/prospecting">Prospecting<\/a>/);
  assert.match(titleOf(prospect), /^Prospect list · /);
  const prep = crumbOf(await (await get(harness, priya, `/companies/${companyId}/prep`)).text());
  assert.ok(prep.includes(`href="/companies/${companyId}">Amberlight Property Partners</a>`));
  const report = crumbOf(await (await get(harness, priya, '/reports/conversion')).text());
  assert.match(report, /<a href="\/reports">Reports<\/a>/);
});

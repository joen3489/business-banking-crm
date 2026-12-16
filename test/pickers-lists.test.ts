import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { PAGE_SIZE } from '../src/http/pages/paging.ts';
import { SMALL_PICKER } from '../src/http/pages/picker.ts';
import { BANKER, freshDatabase, run } from './helpers.ts';
import { addCompany } from './loan-fixtures.ts';

type Reply = { status: number; text: string; location: string | null };
type Web = {
  get: (path: string) => Promise<Reply>;
  post: (path: string, fields: Record<string, string>) => Promise<Reply>;
};

async function withWeb(db: DatabaseSync, actor: Actor, body: (web: Web) => Promise<void>) {
  const token = createSession(db, actor.id);
  const row = db.prepare('SELECT csrf_token FROM sessions WHERE user_id = ?').get(actor.id) as {
    csrf_token: string;
  };
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { cookie: `crm_session=${token}`, origin: 'http://x.test' };
  const read = async (response: Response): Promise<Reply> => ({
    status: response.status,
    location: response.headers.get('location'),
    text: (await response.text()).replace(/<datalist[\s\S]*?<\/datalist>/, ''),
  });
  try {
    await body({
      get: async (path) => read(await fetch(base + path, { headers, redirect: 'manual' })),
      post: async (path, fields) =>
        read(
          await fetch(base + path, {
            method: 'POST',
            headers,
            redirect: 'manual',
            body: new URLSearchParams({
              _csrf: row.csrf_token,
              idempotencyKey: crypto.randomUUID(),
              ...fields,
            }),
          }),
        ),
    });
  } finally {
    server.close();
  }
}

function pipelineId(db: DatabaseSync): string {
  return (db.prepare("SELECT id FROM pipelines WHERE key = 'commercial'").get() as { id: string })
    .id;
}

function dealForm(db: DatabaseSync, fields: Record<string, string>): Record<string, string> {
  const picked = { pipelineId: pipelineId(db), product: 'term_loan', ownerId: '' };
  return {
    _picker: 'companyId:company',
    _form: '/deals',
    _page: '/deals/new',
    ...picked,
    ...fields,
  };
}

test('a picker resolves an exact typed name and refuses an ambiguous or unknown one', async () => {
  const db = freshDatabase();
  const acme = addCompany(db, 'Acme Bakery LLC');
  addCompany(db, 'Twin Foods');
  addCompany(db, 'Twin Foods');
  await withWeb(db, BANKER, async (web) => {
    const form = (await web.get('/deals/new')).text;
    assert.match(form, /<datalist id="suggest-companyId-\d+">/);
    assert.match(form, /<option value="Acme Bakery LLC">/);
    assert.match(form, /<option value="Twin Foods \([0-9a-f]{8}\)">/);
    const typed = await web.post('/deals', dealForm(db, { companyId: ' acme bakery llc ' }));
    assert.equal(typed.status, 303);
    const deal = db.prepare('SELECT company_id FROM deals').get() as { company_id: string };
    assert.equal(deal.company_id, acme);
    const ambiguous = await web.post('/deals', dealForm(db, { companyId: 'Twin Foods' }));
    assert.equal(ambiguous.status, 400);
    assert.match(ambiguous.text, /More than one company is named/);
    const unknown = await web.post('/deals', dealForm(db, { companyId: 'Nobody Inc' }));
    assert.equal(unknown.status, 400);
    assert.match(unknown.text, /No company is named/);
    assert.match(unknown.text, /value="Nobody Inc"/);
    const shortId = db
      .prepare("SELECT id FROM companies WHERE legal_name = 'Twin Foods'")
      .get() as {
      id: string;
    };
    const chosen = `Twin Foods (${shortId.id.slice(0, 8)})`;
    assert.equal((await web.post('/deals', dealForm(db, { companyId: chosen }))).status, 303);
    const byId = await web.post('/deals', dealForm(db, { companyId: acme }));
    assert.equal(byId.status, 303);
  });
});

function manyCompanies(db: DatabaseSync): void {
  for (let index = 0; index < SMALL_PICKER + 5; index += 1) {
    addCompany(db, `Filler ${String(index).padStart(4, '0')}`);
  }
}

test('a large picker searches then chooses, keeps entered values and resolves a typed name', async () => {
  const db = freshDatabase();
  manyCompanies(db);
  const target = addCompany(db, 'Zephyr Metals');
  await withWeb(db, BANKER, async (web) => {
    const form = (await web.get('/deals/new')).text;
    assert.match(form, /<fieldset class="picker">/);
    assert.doesNotMatch(form, /Zephyr Metals/);
    const query = new URLSearchParams({
      _form: '/deals',
      _find: 'companyId',
      _page: '/deals/new',
      companyId: '',
      companyId__q: 'zephyr',
      name: 'Keep this name',
    });
    const withSecrets = new URLSearchParams(query);
    withSecrets.set('_csrf', 'token-value');
    withSecrets.set('idempotencyKey', 'key-value');
    const stripped = await web.get(`/deals/new?${withSecrets}`);
    assert.equal(stripped.status, 303);
    assert.equal(stripped.location, `/deals/new?${query}`);
    const found = (await web.get(`/deals/new?${query}`)).text;
    assert.match(found, new RegExp(`<option value="${target}"[^>]*>Zephyr Metals</option>`));
    assert.doesNotMatch(found, /Filler 0001/);
    assert.match(found, /name="name"[^>]*value="Keep this name"/s);
    assert.match(found, /name="companyId__q"[^>]*value="zephyr"/s);
    assert.match(found, /name="_page" value="\/deals\/new"/);
    const none = new URLSearchParams(query);
    none.set('companyId__q', 'nothing like it');
    assert.match((await web.get(`/deals/new?${none}`)).text, /No company matches/);
    const typed = await web.post(
      '/deals',
      dealForm(db, { _picker: 'companyId:company', companyId: '', companyId__q: 'Zephyr Metals' }),
    );
    assert.equal(typed.status, 303);
    const partial = await web.post('/deals', dealForm(db, { companyId: '', companyId__q: 'Zeph' }));
    assert.equal(partial.status, 400);
    assert.match(partial.text, /No company is named/);
  });
});

function manyDeals(db: DatabaseSync, count: number): void {
  const company = addCompany(db, 'Same Name Holdings');
  for (let index = 0; index < count; index += 1) {
    run(db, BANKER, 'deal.create', {
      companyId: company,
      pipelineId: pipelineId(db),
      product: 'term_loan',
      name: 'Same name',
    });
  }
}

function dealIds(page: string): string[] {
  return [...page.matchAll(/href="\/deals\/([0-9a-f-]{36})"/g)].map((match) => match[1] ?? '');
}

test('lists paginate by 50 with stable order, kept filters and the last page for a far page', async () => {
  const db = freshDatabase();
  manyDeals(db, 120);
  await withWeb(db, BANKER, async (web) => {
    const seen = new Set<string>();
    for (const page of [1, 2, 3]) {
      const text = (await web.get(`/deals?owner=&q=Same&page=${page}`)).text;
      const ids = dealIds(text);
      assert.equal(ids.length, page === 3 ? 20 : PAGE_SIZE);
      ids.forEach((id) => seen.add(id));
      if (page === 2) {
        assert.match(text, /Showing 51–100 of 120/);
        assert.match(text, /rel="prev" href="\?owner=&amp;q=Same&amp;page=1"/);
        assert.match(text, /rel="next" href="\?owner=&amp;q=Same&amp;page=3"/);
      }
    }
    assert.equal(seen.size, 120);
    const far = (await web.get('/deals?owner=&q=Same&page=99')).text;
    assert.match(far, /Showing 101–120 of 120/);
    assert.doesNotMatch(far, /rel="next"/);
    assert.match(far, /href="\/deals\.csv\?owner=&amp;q=Same"/);
    const csv = (await web.get('/deals.csv?q=Same&page=2')).text.trim().split('\r\n');
    assert.equal(csv.length, 121);
    assert.match((await web.get('/deals?owner=&q=nothing-matches')).text, /No deals match/);
  });
});

test('the other list pages paginate and keep their filters', async () => {
  const db = freshDatabase();
  for (let index = 0; index < 55; index += 1) {
    addCompany(db, `Paged Company ${String(index).padStart(3, '0')}`);
  }
  await withWeb(db, BANKER, async (web) => {
    const second = (await web.get('/companies?q=Paged&page=2')).text;
    assert.match(second, /Showing 51–55 of 55/);
    assert.match(second, /rel="prev" href="\?q=Paged&amp;page=1"/);
    for (const path of ['/contacts', '/loans', '/members', '/referral-sources', '/tasks']) {
      assert.equal((await web.get(`${path}?page=7`)).status, 200);
    }
  });
});

test('search keeps the query, groups by type with counts and shows all of one type', async () => {
  const db = freshDatabase();
  for (let index = 0; index < 20; index += 1) {
    addCompany(db, `Birch ${String(index).padStart(2, '0')} Dental`);
  }
  run(db, BANKER, 'contact.create', { firstName: 'Birch', lastName: 'Person' });
  await withWeb(db, BANKER, async (web) => {
    const results = (await web.get('/search?q=birch')).text;
    assert.match(results, /name="q"\s+value="birch"/);
    assert.match(results, /Companies \(20\)/);
    assert.match(results, /Contacts \(1\)/);
    assert.match(results, /Show all 20/);
    assert.doesNotMatch(results, /Show all 1</);
    const all = (await web.get('/search?q=birch&type=companies')).text;
    assert.equal([...all.matchAll(/Birch \d\d Dental/g)].length, 20);
    assert.doesNotMatch(all, /Contacts \(/);
    const empty = (await web.get('/search?q=')).text;
    assert.match(empty, /search box at the top/);
    assert.doesNotMatch(empty, /Companies \(/);
  });
});

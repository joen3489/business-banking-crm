import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createSession } from '../src/auth/sessions.ts';
import type { Actor } from '../src/auth/actor.ts';
import { createApp } from '../src/http/app.ts';
import { ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';
import { addCompany, addDeal } from './loan-fixtures.ts';

type Db = ReturnType<typeof freshDatabase>;
type Reply = { status: number; text: string; location: string | null };

async function withClient(
  db: Db,
  actor: Actor,
  body: (
    get: (path: string) => Promise<Reply>,
    post: (path: string, fields: Record<string, string>) => Promise<Reply>,
  ) => Promise<void>,
): Promise<void> {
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
    text: await response.text(),
    location: response.headers.get('location'),
  });
  try {
    await body(
      async (path) => read(await fetch(base + path, { headers, redirect: 'manual' })),
      async (path, fields) =>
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
    );
  } finally {
    server.close();
  }
}

function seed() {
  const db = freshDatabase();
  const acme = run(db, BANKER, 'company.create', { legalName: 'Acme Bakery LLC' }).id;
  const birch = run(db, BANKER, 'company.create', { legalName: 'Birch Dental' }).id;
  const pat = run(db, BANKER, 'contact.create', {
    firstName: 'Pat',
    lastName: 'Lee',
    email: 'pat@acme.test',
    phone: '(555) 010-2345',
  }).id;
  return { db, acme, birch, pat };
}

test('the membership panel opens, closes and reopens through the company page', async () => {
  const { db, acme } = seed();
  await withClient(db, BANKER, async (get, post) => {
    assert.match((await get(`/companies/${acme}`)).text, /No membership recorded/);
    const opened = await post(`/companies/${acme}/membership`, {
      memberNumber: '000451',
      openedOn: '2026-02-03',
    });
    assert.equal(opened.status, 303);
    const page = await get(`/companies/${acme}`);
    assert.match(page.text, /<strong>000451<\/strong>/);
    assert.match(page.text, /Feb 3, 2026/);
    const id = (db.prepare('SELECT id FROM memberships').get() as { id: string }).id;
    const refused = await post(`/companies/${acme}/membership`, {
      memberNumber: '9',
      openedOn: '2026-02-03',
      _page: `/companies/${acme}`,
      _form: `/companies/${acme}/membership`,
    });
    assert.equal(refused.status, 409);
    const closed = await post(`/members/${id}/close`, {
      closedOn: '2026-05-01',
      expectedVersion: '1',
    });
    assert.equal(closed.location, `/companies/${acme}`);
    assert.match((await get(`/companies/${acme}`)).text, /Former member/);
    assert.equal((await post(`/members/${id}/reopen`, { expectedVersion: '2' })).status, 403);
  });
  await withClient(db, MANAGER, async (get, post) => {
    const id = (db.prepare('SELECT id FROM memberships').get() as { id: string }).id;
    assert.match((await get(`/companies/${acme}`)).text, /Correct details/);
    assert.equal((await post(`/members/${id}/reopen`, { expectedVersion: '2' })).status, 303);
    const row = db.prepare('SELECT lifecycle FROM companies WHERE id = ?').get(acme) as {
      lifecycle: string;
    };
    assert.equal(row.lifecycle, 'member');
  });
});

test('the contact page shows the panel and analysts get no forms', async () => {
  const { db, pat } = seed();
  await withClient(db, BANKER, async (get, post) => {
    assert.equal(
      (await post(`/contacts/${pat}/membership`, { memberNumber: '77', openedOn: '2026-01-01' }))
        .status,
      303,
    );
  });
  await withClient(db, ANALYST, async (get, post) => {
    const page = await get(`/contacts/${pat}`);
    assert.match(page.text, /<strong>77<\/strong>/);
    assert.doesNotMatch(page.text, /Close membership/);
    const id = (db.prepare('SELECT id FROM memberships').get() as { id: string }).id;
    assert.equal((await post(`/members/${id}/close`, { closedOn: '2026-02-01' })).status, 403);
  });
});

test('/members filters, links the holder and exports CSV', async () => {
  const { db, acme, birch, pat } = seed();
  run(db, BANKER, 'membership.open', {
    companyId: acme,
    memberNumber: '0001',
    openedOn: '2026-01-10',
  });
  const closed = run(db, BANKER, 'membership.open', {
    companyId: birch,
    memberNumber: '0002',
    openedOn: '2025-05-01',
  });
  run(db, BANKER, 'membership.close', { id: closed.id, closedOn: '2025-12-01' }, 1);
  run(db, BANKER, 'membership.open', {
    contactId: pat,
    memberNumber: '0003',
    openedOn: '2026-03-01',
  });
  await withClient(db, ANALYST, async (get) => {
    const open = (await get('/members')).text;
    assert.match(open, /0001/);
    assert.match(open, new RegExp(`href="/companies/${acme}"`));
    assert.match(open, new RegExp(`href="/contacts/${pat}"`));
    assert.doesNotMatch(open, /Birch Dental/);
    assert.match((await get('/members?status=closed')).text, /Birch Dental/);
    assert.match((await get('/members?status=all&q=0002')).text, /Birch Dental/);
    const people = (await get('/members?kind=person')).text;
    assert.match(people, /Pat Lee/);
    assert.doesNotMatch(people, /Acme/);
    const window = (await get('/members?from=2026-02-01&to=2026-12-31')).text;
    assert.doesNotMatch(window, /Acme Bakery/);
    assert.match(window, /Pat Lee/);
    const csv = await get('/members.csv?status=all');
    assert.match(csv.text, /^Member number,Member,Kind/);
    assert.match(csv.text, /0002,Birch Dental,company,2025-05-01,2025-12-01/);
  });
});

test('search matches literally, groups results and jumps on an exact number', async () => {
  const { db, acme, pat } = seed();
  run(db, BANKER, 'membership.open', {
    companyId: acme,
    memberNumber: '00451',
    openedOn: '2026-01-10',
  });
  const other = addCompany(db, '100% Pure_Foods');
  addCompany(db, '100 Pure Foods');
  const deal = addDeal(db, other, false);
  db.prepare("UPDATE deals SET name = 'Acme line of credit' WHERE id = ?").run(deal);
  db.prepare(
    `INSERT INTO loans (id, loan_number, borrower_company_id, product, original_amount_cents, status,
       created_by, created_at, updated_at)
     VALUES ('loan-1', 'L-9001', ?, 'term_loan', 100, 'booked', 'test', 'n', 'n')`,
  ).run(acme);
  await withClient(db, ANALYST, async (get) => {
    const acmeHits = (await get('/search?q=acme')).text;
    assert.match(acmeHits, /Companies/);
    assert.match(acmeHits, /Deals/);
    assert.match(acmeHits, /Acme line of credit/);
    assert.match(acmeHits, /pat@acme\.test|Contacts/);
    // Each finds the one company, so the search opens it: the other "100 Pure Foods" never matches.
    const wild = await get('/search?q=%25');
    assert.equal(wild.location, `/companies/${other}`);
    const underscore = (await get('/search?q=e_F')).text;
    assert.match(underscore, /100% Pure_Foods/);
    assert.match((await get('/search?q=zzzz')).text, /No results/);
    assert.match((await get('/search')).text, /search box at the top/);
    const phone = await get('/search?q=555-010');
    assert.equal(phone.location, `/contacts/${pat}`);
    const member = await get('/search?q=00451');
    assert.equal(member.status, 303);
    assert.equal(member.location, `/companies/${acme}`);
    const loan = await get('/search?q=L-9001');
    assert.equal(loan.location, '/loans/loan-1');
    // A part of a number that still finds only one membership opens it too.
    assert.equal((await get('/search?q=0045')).location, `/companies/${acme}`);
  });
});

test('search shows at most 15 per kind', async () => {
  const db = freshDatabase();
  for (let index = 0; index < 20; index += 1) {
    addCompany(db, `Widget ${index}`);
  }
  await withClient(db, BANKER, async (get) => {
    const links = (await get('/search?q=widget')).text.match(/href="\/companies\/[0-9a-f-]{36}"/g);
    assert.equal(links?.length, 15);
  });
});

test('duplicates page is for managers and only lists', async () => {
  const { db, acme, pat } = seed();
  run(db, BANKER, 'company.create', { legalName: 'ACME bakery, LLC', confirmDuplicate: true });
  const twin = run(db, BANKER, 'contact.create', {
    firstName: 'Patricia',
    lastName: 'Lee',
    email: 'PAT@acme.test',
    confirmDuplicate: true,
  }).id;
  await withClient(db, BANKER, async (get) => {
    assert.equal((await get('/companies/duplicates')).status, 403);
  });
  await withClient(db, MANAGER, async (get) => {
    const page = await get('/companies/duplicates');
    assert.equal(page.status, 200);
    assert.match(page.text, new RegExp(`/companies/${acme}`));
    assert.match(page.text, /ACME bakery, LLC/);
    assert.doesNotMatch(page.text, /Birch Dental/);
    assert.match(page.text, new RegExp(`/contacts/${pat}`));
    assert.match(page.text, new RegExp(`/contacts/${twin}`));
  });
  const count = db.prepare('SELECT count(*) AS n FROM companies').get() as { n: number };
  assert.equal(count.n, 3);
});

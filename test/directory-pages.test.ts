import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createSession } from '../src/auth/sessions.ts';
import type { Actor } from '../src/auth/actor.ts';
import { createApp } from '../src/http/app.ts';
import { html } from '../src/http/html.ts';
import { companyPanels, contactPanels } from '../src/http/pages/panels.ts';
import { ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';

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
  const csrf = (
    db.prepare('SELECT csrf_token FROM sessions WHERE user_id = ?').get(actor.id) as {
      csrf_token: string;
    }
  ).csrf_token;
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { cookie: `crm_session=${token}`, origin: 'http://x.test' };
  const read = async (response: Response): Promise<Reply> => ({
    status: response.status,
    text: (await response.text()).replace(/<datalist[\s\S]*?<\/datalist>/, ''),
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
              _csrf: csrf,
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

test('analysts read the lists and records but cannot reach forms or writes', async () => {
  const db = freshDatabase();
  const acme = run(db, BANKER, 'company.create', { legalName: 'Acme LLC' });
  await withClient(db, ANALYST, async (get, post) => {
    assert.equal((await get('/companies')).status, 200);
    assert.equal((await get('/contacts')).status, 200);
    assert.equal((await get(`/companies/${acme.id}`)).status, 200);
    assert.equal((await get('/companies/new')).status, 403);
    assert.equal((await get('/contacts/new')).status, 403);
    assert.equal((await post('/companies', { legalName: 'Nope' })).status, 403);
    assert.equal(
      (await post(`/companies/${acme.id}/archive`, { expectedVersion: '1' })).status,
      403,
    );
  });
});

test('create a company and two contacts with roles through the forms', async () => {
  const db = freshDatabase();
  await withClient(db, BANKER, async (get, post) => {
    const made = await post('/companies', {
      legalName: 'Birch Dental',
      annualRevenueDollars: '1,200,000.00',
    });
    assert.equal(made.status, 303);
    const companyPath = made.location ?? '';
    const companyId = companyPath.split('/').pop() ?? '';
    const preselected = await get(`/contacts/new?companyId=${companyId}`);
    assert.match(preselected.text, /name="companyId"[^>]*value="Birch Dental"/s);
    for (const [first, role, email] of [
      ['Ann', 'owner', 'ann@birch.test'],
      ['Bo', 'cfo', 'bo@birch.test'],
    ]) {
      const result = await post('/contacts', {
        firstName: first,
        lastName: 'Birch',
        email,
        companyId,
        role,
      });
      assert.equal(result.status, 303);
    }
    const page = await get(companyPath);
    assert.match(page.text, /Ann Birch/);
    assert.match(page.text, /bo@birch\.test/);
    assert.match(page.text, /CFO/);
    assert.match(page.text, /1,200,000/);
  });
});

test('a duplicate company re-renders with Create anyway; ticking it creates the record', async () => {
  const db = freshDatabase();
  run(db, BANKER, 'company.create', { legalName: 'Acme LLC' });
  await withClient(db, BANKER, async (_get, post) => {
    const refused = await post('/companies', {
      legalName: 'acme llc',
      _page: '/companies/new',
      _form: '/companies',
    });
    assert.equal(refused.status, 409);
    assert.match(refused.text, /already exists/);
    assert.match(refused.text, /Create anyway/);
    const forced = await post('/companies', { legalName: 'acme llc', confirmDuplicate: 'on' });
    assert.equal(forced.status, 303);
  });
});

test('contact page: emails and phones, primary, remove and a foreign method is a 404', async () => {
  const db = freshDatabase();
  const person = run(db, BANKER, 'contact.create', {
    firstName: 'Cy',
    lastName: 'Ng',
    email: 'cy@x.test',
  });
  const other = run(db, BANKER, 'contact.create', {
    firstName: 'Di',
    lastName: 'Ng',
    email: 'di@x.test',
  });
  const methodId = (id: string) =>
    (db.prepare('SELECT id FROM contact_methods WHERE contact_id = ?').get(id) as { id: string })
      .id;
  await withClient(db, BANKER, async (get, post) => {
    const added = await post(`/contacts/${person.id}/methods`, {
      kind: 'email',
      value: 'cy2@x.test',
    });
    assert.equal(added.status, 303);
    assert.match((await get(`/contacts/${person.id}`)).text, /cy2@x\.test/);
    const foreign = await post(`/contacts/${person.id}/methods/${methodId(other.id)}/remove`, {
      expectedVersion: '1',
    });
    assert.equal(foreign.status, 404);
    const bad = await post(`/contacts/${person.id}/methods`, { kind: 'email', value: 'nope' });
    assert.equal(bad.status, 400);
    const owner = await post(`/contacts/${person.id}/owner`, {
      ownerId: BANKER.id,
      expectedVersion: '1',
    });
    assert.equal(owner.status, 403);
  });
});

test('list filters and CSV', async () => {
  const db = freshDatabase();
  const mine = run(db, BANKER, 'company.create', { legalName: 'Mine Co', city: 'Boise' });
  run(db, MANAGER, 'company.create', { legalName: 'Theirs, Inc', city: 'Reno' });
  const gone = run(db, BANKER, 'company.create', { legalName: 'Gone Co' });
  run(db, BANKER, 'company.archive', { id: gone.id }, 1);
  await withClient(db, BANKER, async (get) => {
    const all = (await get('/companies')).text;
    assert.match(all, /Mine Co/);
    assert.match(all, /Theirs, Inc/);
    assert.doesNotMatch(all, /Gone Co/);
    const owned = (await get('/companies?owner=mine')).text;
    assert.match(owned, /Mine Co/);
    assert.doesNotMatch(owned, /Theirs/);
    assert.match((await get('/companies?owner=none')).text, /Theirs/);
    assert.match((await get('/companies?archived=1')).text, /Gone Co/);
    assert.match((await get('/companies?q=reno')).text, /Theirs/);
    assert.doesNotMatch((await get('/companies?q=reno')).text, /Mine Co/);
    assert.doesNotMatch((await get('/companies?lifecycle=member')).text, /Mine Co/);
    assert.match((await get('/companies?lifecycle=prospect')).text, /Mine Co/);
    const csv = await get('/companies.csv?owner=mine');
    assert.equal(csv.status, 200);
    assert.match(csv.text, /^Name,DBA,Entity type/);
    assert.match(csv.text, /Mine Co/);
    assert.doesNotMatch(csv.text, /Theirs/);
    assert.equal((await get(`/companies/${mine.id}`)).status, 200);
    assert.equal((await get('/companies/missing')).status, 404);
  });
});

test('record pages render registered panels', async () => {
  const db = freshDatabase();
  const acme = run(db, BANKER, 'company.create', { legalName: 'Acme LLC' });
  const person = run(db, BANKER, 'contact.create', { firstName: 'Ed', lastName: 'Ray' });
  const seen: string[] = [];
  const companyPanel = (_db: unknown, _actor: unknown, id: string) => {
    seen.push(id);
    return html`<p>DUMMY COMPANY PANEL</p>`;
  };
  const contactPanel = () => html`<p>DUMMY CONTACT PANEL</p>`;
  companyPanels.push(companyPanel);
  contactPanels.push(contactPanel);
  try {
    await withClient(db, ANALYST, async (get) => {
      const company = await get(`/companies/${acme.id}`);
      assert.match(company.text, /DUMMY COMPANY PANEL/);
      assert.doesNotMatch(company.text, /DUMMY CONTACT PANEL/);
      const contact = await get(`/contacts/${person.id}`);
      assert.match(contact.text, /DUMMY CONTACT PANEL/);
      assert.deepEqual(seen, [acme.id]);
    });
  } finally {
    companyPanels.splice(companyPanels.indexOf(companyPanel), 1);
    contactPanels.splice(contactPanels.indexOf(contactPanel), 1);
  }
});

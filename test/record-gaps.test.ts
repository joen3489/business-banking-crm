import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createSession } from '../src/auth/sessions.ts';
import type { Actor } from '../src/auth/actor.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, pipelineId, stageId } from './deal-helpers.ts';
import {
  ADMIN,
  ANALYST,
  BANKER,
  MANAGER,
  OTHER_BANKER,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';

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

function firstReferral(db: Db, companyId: string): string | null {
  const row = db
    .prepare('SELECT first_referral_source_id AS id FROM companies WHERE id = ?')
    .get(companyId) as { id: string | null };
  return row.id;
}

function newSource(db: Db, name: string): string {
  return run(db, BANKER, 'referralSource.create', { kind: 'cpa', name }).id;
}

test('deal.create and deal.update set the first referral source once', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const first = newSource(db, 'First CPA');
  const second = newSource(db, 'Second CPA');
  const base = { companyId: company, pipelineId: pipelineId(db), product: 'term_loan' };
  const plain = run(db, BANKER, 'deal.create', base);
  assert.equal(firstReferral(db, company), null);
  const referred = run(db, BANKER, 'deal.create', { ...base, referralSourceId: first });
  assert.equal(firstReferral(db, company), first);
  run(db, BANKER, 'deal.create', { ...base, referralSourceId: second });
  assert.equal(firstReferral(db, company), first);
  const audit = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'company' AND command = ?")
    .get('deal.create') as { n: number };
  assert.equal(audit.n, 1);
  const other = addCompany(db, 'Other Co');
  const otherDeal = run(db, BANKER, 'deal.create', { ...base, companyId: other });
  run(
    db,
    BANKER,
    'deal.update',
    { id: otherDeal.id, name: 'Other deal', product: 'term_loan', referralSourceId: second },
    otherDeal.version,
  );
  assert.equal(firstReferral(db, other), second);
  assert.equal(plain.version, 1);
  assert.ok(referred.id);
});

test('deal.create and deal.update keep their role and link refusals', () => {
  const db = freshDatabase();
  const base = { companyId: addCompany(db), pipelineId: pipelineId(db), product: 'term_loan' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'deal.create', base)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.create', { ...base, referralSourceId: 'missing' })),
    404,
  );
  assert.equal(count(db, 'tasks'), 0);
});

function count(db: Db, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

test('a won deal opens one thank-you task, also when it was created with a referral', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const source = newSource(db, 'Lee CPA');
  const deal = run(db, BANKER, 'deal.create', {
    companyId: company,
    pipelineId: pipelineId(db),
    product: 'term_loan',
    requestedAmountCents: 100_000,
    referralSourceId: source,
  });
  const won = run(db, BANKER, 'deal.win', { id: deal.id }, deal.version);
  const manager = run(
    db,
    MANAGER,
    'deal.reopen',
    {
      id: deal.id,
      stageId: stageId(db, pipelineId(db), 'discovery'),
    },
    won.version,
  );
  run(db, BANKER, 'deal.win', { id: deal.id }, manager.version);
  const tasks = db.prepare("SELECT * FROM tasks WHERE type = 'referral_thanks'").all();
  assert.equal(tasks.length, 1);
});

test('activities page filters by type, person, dates and record, and pages', async () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const contact = run(db, BANKER, 'contact.create', { firstName: 'Ann', lastName: 'Birch' });
  run(db, BANKER, 'activity.log', {
    kind: 'call',
    subject: 'Call about rates',
    companyId: company,
    occurredAt: '2026-03-10T15:00:00Z',
  });
  run(db, OTHER_BANKER, 'activity.log', {
    kind: 'note',
    subject: 'Note on Ann',
    contactId: contact.id,
    occurredAt: '2026-04-10T15:00:00Z',
  });
  const hidden = run(db, BANKER, 'activity.log', {
    kind: 'note',
    subject: 'Hidden thing',
    companyId: company,
  });
  run(db, BANKER, 'activity.hide', { id: hidden.id, reason: 'oops' }, hidden.version);
  await withClient(db, ANALYST, async (get) => {
    const all = await get('/activities');
    assert.equal(all.status, 200);
    assert.match(all.text, /Call about rates/);
    assert.match(all.text, /Note on Ann/);
    assert.doesNotMatch(all.text, /Hidden thing/);
    const calls = await get('/activities?kind=call');
    assert.match(calls.text, /Call about rates/);
    assert.doesNotMatch(calls.text, /Note on Ann/);
    const mine = await get(`/activities?owner=${OTHER_BANKER.id}`);
    assert.match(mine.text, /Note on Ann/);
    assert.doesNotMatch(mine.text, /Call about rates/);
    const april = await get('/activities?from=2026-04-01&to=2026-04-30');
    assert.match(april.text, /Note on Ann/);
    assert.doesNotMatch(april.text, /Call about rates/);
    const contacts = await get('/activities?recordType=contactId');
    assert.match(contacts.text, /Note on Ann/);
    assert.doesNotMatch(contacts.text, /Call about rates/);
  });
});

test('the activities page is paged', async () => {
  const db = freshDatabase();
  const company = addCompany(db);
  for (let index = 0; index < 55; index += 1) {
    run(db, BANKER, 'activity.log', { kind: 'note', subject: `Note ${index}`, companyId: company });
  }
  await withClient(db, BANKER, async (get) => {
    const first = await get('/activities');
    assert.match(first.text, /Showing 1–50 of 55/);
    const second = await get('/activities?page=2');
    assert.match(second.text, /Showing 51–55 of 55/);
  });
});

function link(db: Db, role = 'employee') {
  const company = addCompany(db);
  const contact = run(db, BANKER, 'contact.create', { firstName: 'Cy', lastName: 'Dunn' });
  const made = run(db, BANKER, 'companyContact.add', {
    companyId: company,
    contactId: contact.id,
    role,
  });
  return { company, contact: contact.id, link: made };
}

test('companyContact.update changes the role; analysts are refused', () => {
  const db = freshDatabase();
  const { link: made } = link(db);
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'companyContact.update', { id: made.id, role: 'cfo' }, made.version),
    ),
    403,
  );
  const updated = run(
    db,
    BANKER,
    'companyContact.update',
    { id: made.id, role: 'cfo' },
    made.version,
  );
  assert.equal(updated.version, made.version + 1);
  const row = db.prepare('SELECT role FROM company_contacts WHERE id = ?').get(made.id) as {
    role: string;
  };
  assert.equal(row.role, 'cfo');
});

test('the company and contact pages edit a contact role', async () => {
  const db = freshDatabase();
  const { company, contact, link: made } = link(db);
  await withClient(db, BANKER, async (get, post) => {
    assert.match((await get(`/companies/${company}`)).text, /Edit/);
    const fromCompany = await post(`/companies/${company}/people/${made.id}/update`, {
      role: 'cfo',
      ownershipBpsPercent: '25',
      expectedVersion: String(made.version),
    });
    assert.equal(fromCompany.status, 303);
    const row = db
      .prepare('SELECT role, ownership_bps AS bps, version FROM company_contacts WHERE id = ?')
      .get(made.id) as { role: string; bps: number; version: number };
    assert.deepEqual({ role: row.role, bps: row.bps }, { role: 'cfo', bps: 2500 });
    const fromContact = await post(`/contacts/${contact}/roles/${made.id}/update`, {
      role: 'owner',
      ownershipBpsPercent: '25',
      expectedVersion: String(row.version),
    });
    assert.equal(fromContact.status, 303);
    const wrong = await post(`/contacts/${contact}/roles/nope/update`, { role: 'owner' });
    assert.equal(wrong.status, 404);
  });
  await withClient(db, ANALYST, async (_get, post) => {
    const refused = await post(`/companies/${company}/people/${made.id}/update`, { role: 'cfo' });
    assert.equal(refused.status, 403);
  });
});

test('the contacts CSV follows the list filters', async () => {
  const db = freshDatabase();
  run(db, BANKER, 'contact.create', { firstName: 'Mine', lastName: 'Person' });
  run(db, OTHER_BANKER, 'contact.create', { firstName: 'Theirs', lastName: 'Person' });
  await withClient(db, BANKER, async (get) => {
    const csv = await get('/contacts.csv?owner=mine');
    assert.equal(csv.status, 200);
    assert.match(csv.text, /^Name,Title,Companies,Email,Phone,Owner,Archived/);
    assert.match(csv.text, /Mine Person/);
    assert.doesNotMatch(csv.text, /Theirs Person/);
    assert.match((await get('/contacts?owner=mine')).text, /\/contacts\.csv\?[^"]*owner=mine/);
  });
});

test('pipeline.unarchiveStage restores a stage; others are refused', async () => {
  const db = freshDatabase();
  const pipeline = pipelineId(db);
  const stage = stageId(db, pipeline, 'discovery');
  assert.equal(
    statusOf(() => run(db, MANAGER, 'pipeline.unarchiveStage', { id: stage }, 1)),
    409,
  );
  const archived = run(db, MANAGER, 'pipeline.archiveStage', { id: stage }, 1);
  for (const actor of [BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'pipeline.unarchiveStage', { id: stage }, archived.version)),
      403,
    );
  }
  await withClient(db, MANAGER, async (get, post) => {
    assert.match((await get('/admin/pipelines')).text, /Archived stages \(1\)/);
    const back = await post(`/admin/pipelines/stages/${stage}/unarchive`, {
      expectedVersion: String(archived.version),
    });
    assert.equal(back.status, 303);
    assert.doesNotMatch((await get('/admin/pipelines')).text, /Archived stages/);
  });
  const row = db.prepare('SELECT archived FROM pipeline_stages WHERE id = ?').get(stage) as {
    archived: number;
  };
  assert.equal(row.archived, 0);
});

test('admins archive and restore branches; history and pickers follow', async () => {
  const db = freshDatabase();
  const branch = run(db, ADMIN, 'branch.create', { name: 'Old Town' });
  for (const actor of [MANAGER, BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'branch.archive', { id: branch.id }, branch.version)),
      403,
    );
  }
  run(db, ADMIN, 'user.setBranch', { id: BANKER.id, branchId: branch.id }, 1);
  const archived = run(db, ADMIN, 'branch.archive', { id: branch.id }, branch.version);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'branch.archive', { id: branch.id }, archived.version)),
    409,
  );
  assert.equal(
    statusOf(() =>
      run(db, ADMIN, 'user.setBranch', { id: OTHER_BANKER.id, branchId: branch.id }, 1),
    ),
    400,
  );
  const kept = db.prepare('SELECT branch_id FROM users WHERE id = ?').get(BANKER.id) as {
    branch_id: string;
  };
  assert.equal(kept.branch_id, branch.id);
  await withClient(db, ADMIN, async (get, post) => {
    assert.match((await get('/admin/branches')).text, /Archived/);
    const restored = await post(`/admin/branches/${branch.id}/restore`, {
      expectedVersion: String(archived.version),
    });
    assert.equal(restored.status, 303);
  });
  const row = db.prepare('SELECT archived FROM branches WHERE id = ?').get(branch.id) as {
    archived: number;
  };
  assert.equal(row.archived, 0);
});

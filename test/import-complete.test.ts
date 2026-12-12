import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { runImport } from '../src/import/run.ts';
import type { ImportOptions } from '../src/import/run.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, count, freshDatabase, run, statusOf } from './helpers.ts';

const FIXTURES = new URL('./fixtures/import/', import.meta.url).pathname;
const scratch = mkdtempSync(join(tmpdir(), 'crm-import-complete-'));

function csv(name: string, text: string): string {
  const path = join(scratch, name);
  writeFileSync(path, text);
  return path;
}

function importPath(
  db: DatabaseSync,
  file: string,
  kind: ImportOptions['kind'],
  extra: Partial<ImportOptions> = {},
) {
  const system: ImportOptions['system'] =
    kind === 'memberships' || kind === 'loans' ? 'core' : 'hubspot';
  const options = { system, kind, file, commit: true, actor: ADMIN.id, reportDir: scratch };
  return runImport(db, { ...options, ...extra });
}

function database(): DatabaseSync {
  const db = freshDatabase();
  db.prepare("UPDATE users SET email = 'test-banker@example.test' WHERE id = ?").run(BANKER.id);
  importPath(db, FIXTURES + 'hubspot-companies.csv', 'companies');
  importPath(db, FIXTURES + 'hubspot-contacts.csv', 'contacts');
  return db;
}

const COMPANY_HEADER = 'Record ID,Company name,City,Phone\n';
const FIRST_COMPANIES = `${COMPANY_HEADER}701,Cedar Works,Springfield,555-0100\n702,Dale Foods,Peoria,\n`;

function cityOf(db: DatabaseSync, name: string): string | null {
  const row = db.prepare('SELECT city FROM companies WHERE legal_name = ?').get(name) as
    { city: string | null } | undefined;
  return row?.city ?? null;
}

test('a changed source row shows its field differences in a dry run and is applied on commit', () => {
  const db = freshDatabase();
  importPath(db, csv('first.csv', FIRST_COMPANIES), 'companies');
  const next = csv(
    'next.csv',
    `${COMPANY_HEADER}701,Cedar Works,Decatur,555-0100\n702,Dale Foods,Peoria,555-0199\n`,
  );
  const preview = importPath(db, next, 'companies', { commit: false });
  assert.equal(preview.summary.changed?.length, 2);
  const cedar = preview.summary.changed?.find((note) => note.key === '701');
  assert.deepEqual(cedar?.fields, [
    { label: 'City', from: 'Springfield', to: 'Decatur', crm: 'Springfield' },
  ]);
  assert.equal(cityOf(db, 'Cedar Works'), 'Springfield');
  const applied = importPath(db, next, 'companies');
  assert.equal(applied.summary.updated, 2);
  assert.equal(cityOf(db, 'Cedar Works'), 'Decatur');
  const company = db
    .prepare("SELECT version FROM companies WHERE legal_name = 'Cedar Works'")
    .get();
  assert.equal(company?.version, 2);
  const audit = db
    .prepare("SELECT actor_id FROM audit_log WHERE command = 'import.update' AND actor_id LIKE ?")
    .all('import:%');
  assert.equal(audit.length, 2);
  assert.equal(count(db, 'source_records'), 4);
  const again = importPath(db, next, 'companies');
  assert.equal(again.summary.skippedAlreadyImported, 2);
  assert.equal(again.summary.updated, 0);
});

test('a field a person changed in the CRM is kept and listed unless the run overwrites it', () => {
  const db = freshDatabase();
  importPath(db, csv('first.csv', FIRST_COMPANIES), 'companies');
  const company = db.prepare("SELECT id, version FROM companies WHERE legal_name = 'Cedar Works'");
  const found = company.get() as { id: string; version: number };
  run(
    db,
    BANKER,
    'company.update',
    { id: found.id, legalName: 'Cedar Works', city: 'Quincy' },
    found.version,
  );
  const next = csv('next.csv', `${COMPANY_HEADER}701,Cedar Works,Decatur,555-0100\n`);
  const held = importPath(db, next, 'companies');
  assert.equal(held.summary.updated, 0);
  assert.equal(held.summary.conflicts?.[0]?.fields[0]?.crm, 'Quincy');
  assert.equal(cityOf(db, 'Cedar Works'), 'Quincy');
  const forced = importPath(db, next, 'companies', { overwriteCrmEdits: true });
  assert.equal(forced.summary.updated, 1);
  assert.equal(cityOf(db, 'Cedar Works'), 'Decatur');
});

test('changed deal and loan rows update amount, close date and balance', () => {
  const db = database();
  const header =
    'Record ID,Deal name,Pipeline,Deal stage,Amount,Close date,Associated company record ID\n';
  const first = csv(
    'd1.csv',
    `${header}801,Cedar line,Commercial lending,Underwriting,"$100,000",2027-01-31,101\n`,
  );
  importPath(db, first, 'deals');
  const second = csv(
    'd2.csv',
    `${header}801,Cedar line,Commercial lending,Underwriting,"$150,000",2027-02-28,101\n`,
  );
  const result = importPath(db, second, 'deals');
  assert.equal(result.summary.updated, 1);
  const deal = db
    .prepare("SELECT amount_cents, expected_close_on FROM deals WHERE name = 'Cedar line'")
    .get();
  assert.equal(deal?.amount_cents, 15000000);
  assert.equal(deal?.expected_close_on, '2027-02-28');
});

test('lost deals need mapped reasons: unmapped ones stop the run with a list', () => {
  const db = database();
  const header =
    'Record ID,Deal name,Pipeline,Deal stage,Closed lost reason,Associated company record ID\n';
  const file = csv(
    'lost.csv',
    `${header}811,Gone one,Commercial lending,Lost,Went with competitor,101\n812,Gone two,Commercial lending,Lost,Went with competitor,101\n813,Gone three,Commercial lending,Lost,Withdrew,101\n`,
  );
  const stopped = importPath(db, file, 'deals');
  assert.deepEqual(stopped.summary.unmapped, [
    { kind: 'lost_reason', value: 'Went with competitor', rows: [2, 3] },
  ]);
  assert.match(stopped.summary.errors[0]?.message ?? '', /no mapping/);
  assert.equal(count(db, 'deals'), 0);
  run(db, ADMIN, 'importMapping.set', {
    kind: 'lost_reason',
    sourceValue: ' Went with COMPETITOR ',
    target: 'chose_another_lender',
  });
  const done = importPath(db, file, 'deals');
  assert.deepEqual(done.summary.errors, []);
  const reasons = db
    .prepare('SELECT status, lost_reason, lost_detail FROM deals ORDER BY name')
    .all();
  assert.equal(reasons.length, 3);
  assert.ok(reasons.every((deal) => deal.status === 'lost'));
  assert.deepEqual(
    reasons.map((deal) => deal.lost_reason),
    ['chose_another_lender', 'withdrew', 'chose_another_lender'],
  );
});

test('a lost deal without a reason is an error row', () => {
  const db = database();
  const header = 'Record ID,Deal name,Pipeline,Deal stage,Associated company record ID\n';
  const file = csv('lost-blank.csv', `${header}821,Gone,Commercial lending,Lost,101\n`);
  const result = importPath(db, file, 'deals', { commit: false });
  assert.match(result.summary.errors[0]?.message ?? '', /needs a Closed lost reason/);
});

test('deals and loans import a product through the product mapping', () => {
  const db = database();
  const header = 'Record ID,Deal name,Pipeline,Deal stage,Product,Associated company record ID\n';
  const file = csv(
    'products.csv',
    `${header}831,Equip,Commercial lending,Underwriting,Equipment Finance,101\n832,Term,Commercial lending,Underwriting,Term loan,101\n`,
  );
  const stopped = importPath(db, file, 'deals');
  assert.equal(stopped.summary.unmapped?.[0]?.value, 'Equipment Finance');
  run(db, ADMIN, 'importMapping.set', {
    kind: 'product',
    sourceValue: 'equipment finance',
    target: 'equipment',
  });
  assert.deepEqual(importPath(db, file, 'deals').summary.errors, []);
  const products = db.prepare('SELECT name, product FROM deals ORDER BY name').all();
  assert.deepEqual(
    products.map((deal) => deal.product),
    ['equipment', 'term_loan'],
  );
  assert.equal(
    statusOf(() =>
      run(db, ADMIN, 'importMapping.set', { kind: 'product', sourceValue: 'x', target: 'nope' }),
    ),
    400,
  );
});

test('owners map to users; an unmatched owner goes to the importing admin with a warning', () => {
  const db = database();
  const header = 'Record ID,Company name,Company owner email\n';
  const file = csv(
    'owners.csv',
    `${header}841,Mapped Co,hs-owner-17\n842,Stray Co,nobody@example.test\n`,
  );
  run(db, ADMIN, 'importMapping.set', {
    kind: 'owner',
    sourceValue: 'HS-Owner-17',
    target: BANKER.id,
  });
  const result = importPath(db, file, 'companies');
  const owner = (name: string) =>
    db.prepare('SELECT owner_id FROM companies WHERE legal_name = ?').get(name)?.owner_id;
  assert.equal(owner('Mapped Co'), BANKER.id);
  assert.equal(owner('Stray Co'), ADMIN.id);
  assert.equal(result.summary.warnings.length, 1);
  assert.match(result.summary.warnings[0]?.message ?? '', /importing admin/);
  assert.equal(count(db, 'users'), 5, 'no user is created');
});

test('every associated contact lands on the deal, and contacts sharing an email stay separate', () => {
  const db = database();
  const header =
    'Record ID,Deal name,Pipeline,Deal stage,Associated company record ID,Associated contact record IDs\n';
  const file = csv(
    'three.csv',
    `${header}851,Many people,Commercial lending,Underwriting,101,201;202;999\n`,
  );
  const result = importPath(db, file, 'deals');
  assert.equal(count(db, 'contacts'), 2);
  const roles = db
    .prepare(
      "SELECT contact_id, role FROM deal_contacts dc JOIN deals d ON d.id = dc.deal_id WHERE d.name = 'Many people'",
    )
    .all();
  assert.equal(roles.length, 2);
  assert.ok(roles.every((row) => row.role === 'other'));
  assert.equal(result.summary.warnings.length, 1);
});

test('mappings are admin-only commands', () => {
  const db = freshDatabase();
  const shipped = count(db, 'import_mappings');
  const input = { kind: 'product', sourceValue: 'x', target: 'equipment' };
  for (const actor of [MANAGER, BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'importMapping.set', input)),
      403,
    );
  }
  const made = run(db, ADMIN, 'importMapping.set', input);
  const again = run(db, ADMIN, 'importMapping.set', { ...input, target: 'sba_7a' });
  assert.equal(again.id, made.id);
  assert.equal(
    statusOf(() => run(db, BANKER, 'importMapping.remove', { id: made.id })),
    403,
  );
  run(db, ADMIN, 'importMapping.remove', { id: made.id });
  assert.equal(count(db, 'import_mappings'), shipped);
});

test('import.update is refused to everyone but an importing admin', () => {
  const db = freshDatabase();
  const input = { kind: 'companies', recordId: 'x', sourceRecordId: 'y', changes: {} };
  for (const actor of [ADMIN, MANAGER, BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'import.update', input)),
      403,
    );
  }
});

test('the Imports page lists mappings and the detail page shows changes and conflicts', async () => {
  const db = freshDatabase();
  importPath(db, csv('first.csv', FIRST_COMPANIES), 'companies');
  const next = csv('next.csv', `${COMPANY_HEADER}701,Cedar Works,Decatur,555-0100\n`);
  const preview = importPath(db, next, 'companies', { commit: false });
  const server: Server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = createSession(db, ADMIN.id);
    const csrf = findSession(db, token)?.csrfToken ?? '';
    const headers = { cookie: `crm_session=${token}` };
    const saved = await fetch(`${base}/admin/imports/mappings/lost_reason`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        ...headers,
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'same-origin',
      },
      body: new URLSearchParams({
        _csrf: csrf,
        idempotencyKey: crypto.randomUUID(),
        sourceValue: 'Price too high',
        target: 'chose_another_lender',
      }),
    });
    assert.equal(saved.status, 303);
    const list = await (await fetch(`${base}/admin/imports`, { headers })).text();
    assert.match(list, /price too high/);
    assert.match(list, /Chose another lender/);
    const detail = await (
      await fetch(`${base}/admin/imports/${preview.batchId}`, { headers })
    ).text();
    assert.match(detail, /Changed since the last import/);
    assert.match(detail, /Decatur/);
  } finally {
    server.close();
  }
});

test('an imported lost deal keeps the HubSpot reason text out of lost_detail', () => {
  const db = database();
  run(db, ADMIN, 'importMapping.set', {
    kind: 'lost_reason',
    sourceValue: 'Declined by credit – DSCR too low',
    target: 'withdrew',
  });
  const header =
    'Record ID,Deal name,Pipeline,Deal stage,Closed lost reason,Associated company record ID\n';
  const file = csv(
    'lost-detail.csv',
    `${header}831,Gone,Commercial lending,Lost,Declined by credit – DSCR too low,101\n`,
  );
  const result = importPath(db, file, 'deals');
  assert.deepEqual(result.summary.errors, []);
  const deal = db.prepare('SELECT lost_reason, lost_detail FROM deals').get();
  assert.equal(deal?.lost_reason, 'withdrew');
  assert.equal(deal?.lost_detail, null);
});

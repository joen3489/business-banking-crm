import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { runImport } from '../src/import/run.ts';
import type { ImportOptions } from '../src/import/run.ts';
import { runProspectImport } from '../src/import/prospects.ts';
import { ADMIN, BANKER, MANAGER, count, freshDatabase, run, statusOf } from './helpers.ts';

const scratch = mkdtempSync(join(tmpdir(), 'crm-import-round-two-'));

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
  const options = {
    system: 'hubspot',
    kind,
    file,
    commit: true,
    actor: ADMIN.id,
    reportDir: scratch,
  };
  return runImport(db, { ...options, ...extra } as ImportOptions);
}

function database(): DatabaseSync {
  const db = freshDatabase();
  db.prepare("UPDATE users SET email = 'banker@example.test' WHERE id = ?").run(BANKER.id);
  db.prepare("UPDATE users SET email = 'manager@example.test' WHERE id = ?").run(MANAGER.id);
  importPath(db, csv('co.csv', 'Record ID,Company name\n101,Acme Co\n102,Birch Co\n'), 'companies');
  return db;
}

const CONTACT_HEADER = 'Record ID,First name,Last name,Email,Phone,Associated company record ID\n';

function contactRows(db: DatabaseSync, name: string) {
  return db
    .prepare(
      `SELECT m.kind, m.value, m.is_primary FROM contact_methods m
       JOIN contacts c ON c.id = m.contact_id WHERE c.display_name = ? ORDER BY m.created_at, m.id`,
    )
    .all(name) as { kind: string; value: string; is_primary: number }[];
}

test('a changed contact email and phone are added as primary and the old ones stay', () => {
  const db = database();
  importPath(
    db,
    csv('c1.csv', `${CONTACT_HEADER}201,Ann,Lee,ann@old.test,555-010-1111,101\n`),
    'contacts',
  );
  const next = `${CONTACT_HEADER}201,Ann,Lee,ann@new.test,555-010-2222,102\n`;
  const preview = importPath(db, csv('c2.csv', next), 'contacts', { commit: false });
  assert.deepEqual(
    preview.summary.changed?.[0]?.fields.map((field) => field.label),
    ['Email', 'Phone', 'Company link added'],
  );
  assert.equal(contactRows(db, 'Ann Lee').length, 2, 'a dry run changes nothing');
  const done = importPath(db, csv('c2.csv', next), 'contacts');
  assert.equal(done.summary.updated, 1);
  const methods = contactRows(db, 'Ann Lee');
  assert.equal(methods.length, 4);
  const primary = methods.filter((method) => method.is_primary === 1).map((m) => m.value);
  assert.deepEqual(primary.sort(), ['555-010-2222', 'ann@new.test']);
  const links = db.prepare('SELECT count(*) AS n FROM company_contacts').get();
  assert.equal(links?.n, 2, 'the new company link is added; the first stays');
  assert.equal(importPath(db, csv('c2.csv', next), 'contacts').summary.skippedAlreadyImported, 1);
});

test('a primary email a person changed is kept and listed', () => {
  const db = database();
  importPath(db, csv('c1.csv', `${CONTACT_HEADER}201,Ann,Lee,ann@old.test,,101\n`), 'contacts');
  const method = db.prepare("SELECT id, version FROM contact_methods WHERE kind = 'email'").get();
  run(db, ADMIN, 'contactMethod.update', { id: method?.id, value: 'ann@edited.test' }, 1);
  const next = csv('c2.csv', `${CONTACT_HEADER}201,Ann,Lee,ann@new.test,,101\n`);
  const held = importPath(db, next, 'contacts');
  assert.equal(held.summary.conflicts?.length, 1);
  assert.equal(contactRows(db, 'Ann Lee').length, 1);
  const forced = importPath(db, next, 'contacts', { overwriteCrmEdits: true });
  assert.equal(forced.summary.updated, 1);
  assert.equal(contactRows(db, 'Ann Lee').length, 2);
});

test('a changed row the CRM already matches, or that differs only in unapplied columns, stores the new version', () => {
  const db = database();
  const header = 'Record ID,Company name,Industry,Company owner email\n';
  importPath(db, csv('i1.csv', `${header}301,Dune Co,Retail,\n`), 'companies');
  db.prepare("UPDATE companies SET industry = 'Farming' WHERE legal_name = 'Dune Co'").run();
  const matches = csv('i2.csv', `${header}301,Dune Co,Farming,\n`);
  const stored = importPath(db, matches, 'companies');
  assert.equal(stored.summary.matched, 1);
  assert.equal(stored.summary.updated, 0);
  assert.equal(importPath(db, matches, 'companies').summary.skippedAlreadyImported, 1);
  const unmapped = csv('i3.csv', `${header}301,Dune Co,Farming,ghost@example.test\n`);
  const ignored = importPath(db, unmapped, 'companies');
  assert.equal(ignored.summary.matched, 1);
  assert.match(ignored.summary.warnings[0]?.message ?? '', /owner is kept/);
  assert.equal(importPath(db, unmapped, 'companies').summary.skippedAlreadyImported, 1);
});

test('company owners follow the owner mapping and a person-set owner is kept', () => {
  const db = database();
  const header = 'Record ID,Company name,Company owner email\n';
  importPath(db, csv('o1.csv', `${header}401,Owned Co,banker@example.test\n`), 'companies');
  run(db, ADMIN, 'importMapping.set', { kind: 'owner', sourceValue: 'hs-9', target: MANAGER.id });
  const next = csv('o2.csv', `${header}401,Owned Co,hs-9\n`);
  const done = importPath(db, next, 'companies');
  assert.equal(done.summary.updated, 1);
  const owner = () =>
    db.prepare("SELECT owner_id FROM companies WHERE legal_name = 'Owned Co'").get();
  assert.equal(owner()?.owner_id, MANAGER.id);
  const stray = csv('o3.csv', `${header}401,Owned Co,nobody@example.test\n`);
  const warned = importPath(db, stray, 'companies');
  assert.match(warned.summary.warnings[0]?.message ?? '', /owner is kept/);
  assert.equal(owner()?.owner_id, MANAGER.id);
});

const DEAL_HEADER =
  'Record ID,Deal name,Pipeline,Deal stage,Amount,Close date,Associated company record ID,Associated contact record IDs,Contact association labels,Referral source,Deal owner email,Closed lost reason\n';

function dealRow(fields: Record<string, string>): string {
  const base = {
    id: '501',
    stage: 'Underwriting',
    contacts: '',
    labels: '',
    referral: '',
    owner: '',
    lost: '',
  };
  const f = { ...base, ...fields };
  return `${f.id},Line,Commercial lending,${f.stage},"$100,000",2027-03-01,101,${f.contacts},${f.labels},${f.referral},${f.owner},${f.lost}\n`;
}

function dealNow(db: DatabaseSync) {
  return db.prepare("SELECT * FROM deals WHERE name = 'Line'").get();
}

test('a stage change moves an open deal; won opens the referral thank-you task', () => {
  const db = database();
  run(db, ADMIN, 'referralSource.create', { kind: 'cpa', name: 'Pat the CPA' });
  const stages = db
    .prepare(
      `SELECT s.name FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
       WHERE p.name = 'Commercial lending' AND s.kind = 'open' ORDER BY s.position`,
    )
    .all() as { name: string }[];
  const [first, second] = stages.map((stage) => stage.name);
  const created = importPath(
    db,
    csv('d1.csv', DEAL_HEADER + dealRow({ stage: first ?? '', referral: 'Pat the CPA' })),
    'deals',
  );
  assert.deepEqual(created.summary.errors, []);
  assert.ok(dealNow(db)?.referral_source_id);
  const moved = importPath(
    db,
    csv('d2.csv', DEAL_HEADER + dealRow({ stage: second ?? '', referral: 'Pat the CPA' })),
    'deals',
  );
  assert.equal(moved.summary.updated, 1);
  assert.equal(dealNow(db)?.status, 'open');
  assert.notEqual(dealNow(db)?.stage_id, undefined);
  const won = importPath(
    db,
    csv('d3.csv', DEAL_HEADER + dealRow({ stage: 'Booked', referral: 'Pat the CPA' })),
    'deals',
  );
  assert.deepEqual(won.summary.errors, []);
  assert.equal(dealNow(db)?.status, 'won');
  const tasks = db.prepare("SELECT count(*) AS n FROM tasks WHERE type = 'referral_thanks'").get();
  assert.equal(tasks?.n, 1);
});

test('a lost stage uses the lost-reason mapping; a closed deal keeps its stage with a warning', () => {
  const db = database();
  run(db, ADMIN, 'importMapping.set', {
    kind: 'lost_reason',
    sourceValue: 'Went with competitor',
    target: 'chose_another_lender',
  });
  importPath(db, csv('d1.csv', DEAL_HEADER + dealRow({})), 'deals');
  const lost = dealRow({ stage: 'Lost', lost: 'Went with competitor' });
  const done = importPath(db, csv('d2.csv', DEAL_HEADER + lost), 'deals');
  assert.deepEqual(done.summary.errors, []);
  assert.equal(dealNow(db)?.status, 'lost');
  assert.equal(dealNow(db)?.lost_reason, 'chose_another_lender');
  const back = dealRow({ stage: 'Booked' });
  const reopened = importPath(db, csv('d3.csv', DEAL_HEADER + back), 'deals');
  assert.match(reopened.summary.warnings.map((w) => w.message).join(), /closed in the CRM/);
  assert.equal(dealNow(db)?.status, 'lost');
});

test('association labels map to deal roles; unmapped labels are Other with a warning', () => {
  const db = database();
  importPath(
    db,
    csv('c1.csv', `${CONTACT_HEADER}201,Ann,Lee,ann@x.test,,101\n202,Bo,Kim,bo@x.test,,101\n`),
    'contacts',
  );
  run(db, ADMIN, 'importMapping.set', {
    kind: 'contact_role',
    sourceValue: 'Signing authority',
    target: 'borrower_signer',
  });
  const result = importPath(
    db,
    csv(
      'd1.csv',
      DEAL_HEADER + dealRow({ contacts: '201;202', labels: 'Signing authority;Mystery' }),
    ),
    'deals',
  );
  const roles = db
    .prepare(
      `SELECT c.first_name, dc.role FROM deal_contacts dc JOIN contacts c ON c.id = dc.contact_id ORDER BY c.first_name`,
    )
    .all();
  assert.deepEqual(
    roles.map((row) => [row.first_name, row.role]),
    [
      ['Ann', 'borrower_signer'],
      ['Bo', 'other'],
    ],
  );
  assert.match(result.summary.warnings[0]?.message ?? '', /Mystery/);
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'importMapping.set', {
        kind: 'contact_role',
        sourceValue: 'x',
        target: 'other',
      }),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, ADMIN, 'importMapping.set', {
        kind: 'contact_role',
        sourceValue: 'x',
        target: 'nope',
      }),
    ),
    400,
  );
});

test('a new contact association is added to the deal and none is removed', () => {
  const db = database();
  importPath(
    db,
    csv('c1.csv', `${CONTACT_HEADER}201,Ann,Lee,ann@x.test,,101\n202,Bo,Kim,bo@x.test,,101\n`),
    'contacts',
  );
  importPath(db, csv('d1.csv', DEAL_HEADER + dealRow({ contacts: '201' })), 'deals');
  const next = csv('d2.csv', DEAL_HEADER + dealRow({ contacts: '202', labels: 'Guarantor' }));
  importPath(db, next, 'deals');
  const roles = db.prepare('SELECT role FROM deal_contacts ORDER BY role').all();
  assert.deepEqual(
    roles.map((row) => row.role),
    ['guarantor', 'other'],
  );
});

test('an unknown or ambiguous referral source is a warning and leaves the deal without one', () => {
  const db = database();
  run(db, ADMIN, 'referralSource.create', { kind: 'cpa', name: 'Twin' });
  run(db, ADMIN, 'referralSource.create', { kind: 'attorney', name: 'Twin' });
  const result = importPath(
    db,
    csv('d1.csv', DEAL_HEADER + dealRow({ referral: 'Twin' })),
    'deals',
  );
  assert.equal(dealNow(db)?.referral_source_id, null);
  assert.match(result.summary.warnings[0]?.message ?? '', /More than one referral source/);
});

const PROSPECT_HEADER = 'Company name,Contact name,Contact email,Account number\n';

function prospectOptions(file: string, commit: boolean) {
  return {
    listName: 'Chamber leads',
    file,
    commit,
    actor: ADMIN.id,
    asEmail: 'banker@example.test',
    reportDir: scratch,
  };
}

test('a prospect list import matches only unique records, creates the rest and fills the list', () => {
  const db = database();
  importPath(db, csv('c1.csv', `${CONTACT_HEADER}201,Ann,Lee,ann@x.test,,101\n`), 'contacts');
  importPath(db, csv('co2.csv', 'Record ID,Company name\n103,Twin Co\n104,Twin Co\n'), 'companies');
  const file = csv(
    'p1.csv',
    `${PROSPECT_HEADER}Acme Co,Ann Lee,ann@x.test,111\nNew Co,Cy Park,cy@x.test,222\nTwin Co,,,\nOnly Co,,,\nOnly Co,,,\n`,
  );
  const preview = runProspectImport(db, prospectOptions(file, false));
  assert.deepEqual(preview.summary.errors, []);
  assert.equal(count(db, 'prospect_lists'), 0, 'a dry run keeps nothing');
  const done = runProspectImport(db, prospectOptions(file, true));
  assert.equal(done.summary.listCreated, true);
  assert.equal(done.summary.contactsMatched, 1);
  assert.equal(done.summary.contactsCreated, 1);
  assert.equal(done.summary.companiesMatched, 2);
  assert.equal(done.summary.companiesCreated, 3);
  assert.equal(done.summary.alreadyOnList, 1);
  assert.equal(done.summary.entriesAdded, 4);
  assert.equal(done.summary.droppedColumns[0], 'Account number');
  const list = db.prepare('SELECT owner_user_id FROM prospect_lists').get();
  assert.equal(list?.owner_user_id, BANKER.id);
  const twins = db
    .prepare("SELECT count(*) AS n FROM companies WHERE legal_name = 'Twin Co'")
    .get();
  assert.equal(twins?.n, 3, 'an ambiguous name creates a new record, never a merge');
  const sources = db
    .prepare("SELECT count(*) AS n FROM source_records WHERE source_system = 'prospects'")
    .get();
  assert.equal(sources?.n, 4);
  const again = runProspectImport(db, prospectOptions(file, true));
  assert.equal(again.summary.listCreated, false);
  assert.equal(again.summary.entriesAdded, 1, 'only the ambiguous Twin Co is new again');
});

test('a prospect import needs an admin actor and a writer as the list owner', () => {
  const db = database();
  const file = csv('p2.csv', `${PROSPECT_HEADER}Acme Co,,,\n`);
  assert.throws(
    () => runProspectImport(db, { ...prospectOptions(file, true), actor: BANKER.id }),
    /admin/,
  );
  assert.throws(
    () => runProspectImport(db, { ...prospectOptions(file, true), asEmail: 'nobody@example.test' }),
    /No active/,
  );
  const bad = csv('p3.csv', `${PROSPECT_HEADER}Acme Co,Ann,not-an-email,\n`);
  const failed = runProspectImport(db, prospectOptions(bad, true));
  assert.equal(failed.summary.errors.length, 1);
  assert.equal(count(db, 'prospect_lists'), 0, 'any error keeps nothing');
});

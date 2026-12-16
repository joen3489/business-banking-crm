import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { clearChoiceCache } from '../src/domain/choices.ts';
import { PRODUCTS, labelOf } from '../src/domain/vocab.ts';
import { parseDefinition } from '../src/reports/builder-definition.ts';
import { runBuilder } from '../src/reports/builder-sql.ts';
import { csvRows } from '../src/reports/table.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import { reader, start } from './reports-harness.ts';

function productId(db: DatabaseSync, key: string): string {
  return (db.prepare('SELECT id FROM products WHERE key = ?').get(key) as { id: string }).id;
}

function newDeal(db: DatabaseSync, pipeline: string, product: string) {
  return run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: pipelineId(db, pipeline),
    product,
    requestedAmountCents: 100_000_00,
  });
}

const DETAILS = { family: 'other', amountMeaning: 'annual_fees', isLending: false };

test('managers and admins add, edit, reorder, archive and restore products; each change is audited', () => {
  const db = freshDatabase();
  const deposits = pipelineId(db, 'deposits');
  const input = { label: 'Escrow services', pipelineId: deposits, ...DETAILS };
  for (const actor of [BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'product.create', input)),
      403,
    );
  }
  const created = run(db, MANAGER, 'product.create', input);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'product.create', { ...input, label: 'escrow services' })),
    409,
  );
  const update = { ...input, id: created.id, label: 'Escrow', family: 'treasury' };
  const edited = run(db, ADMIN, 'product.update', update, 1);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'product.update', update, 1)),
    409,
  );
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(created.id) as Record<
    string,
    unknown
  >;
  assert.deepEqual([row.key, row.label, row.family], ['escrow_services', 'Escrow', 'treasury']);
  const payroll = db.prepare("SELECT position FROM products WHERE key = 'payroll_services'").get();
  const moved = run(db, ADMIN, 'product.move', { id: created.id, direction: 'up' }, 2);
  const after = db.prepare("SELECT position FROM products WHERE key = 'escrow_services'").get();
  assert.equal(after?.position, payroll?.position);
  const archived = run(db, ADMIN, 'product.archive', { id: created.id }, moved.version);
  assert.equal(
    statusOf(() => newDeal(db, 'deposits', 'escrow_services')),
    400,
  );
  run(db, ADMIN, 'product.restore', { id: created.id }, archived.version);
  assert.equal(newDeal(db, 'deposits', 'escrow_services').version, 1);
  const audits = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command LIKE 'product.%'")
    .get() as { n: number };
  assert.equal(audits.n, 5);
  assert.equal(edited.version, 2);
});

test('concept intake products cannot be archived or moved to another pipeline', () => {
  const db = freshDatabase();
  const id = productId(db, 'term_loan');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'product.archive', { id }, 1)),
    409,
  );
  const moved = { id, label: 'Term loan', family: 'conventional_lending' };
  const elsewhere = { ...moved, pipelineId: pipelineId(db, 'sba') };
  const terms = { amountMeaning: 'loan_amount', isLending: true };
  assert.equal(
    statusOf(() => run(db, ADMIN, 'product.update', { ...elsewhere, ...terms }, 1)),
    409,
  );
  const renamed = { ...moved, label: 'Business term loan', pipelineId: pipelineId(db) };
  run(db, ADMIN, 'product.update', { ...renamed, ...terms }, 1);
  assert.equal(labelOf(PRODUCTS, 'term_loan'), 'Business term loan');
});

test("a deal's product must belong to its pipeline, on create and on a product change", () => {
  const db = freshDatabase();
  const error = (() => {
    try {
      newDeal(db, 'commercial', 'sba_7a');
      return '';
    } catch (caught) {
      return (caught as Error).message;
    }
  })();
  assert.match(error, /"SBA 7\(a\)" belongs to the SBA lending pipeline/);
  assert.equal(
    statusOf(() => newDeal(db, 'commercial', 'merchant_processing')),
    400,
  );
  const deal = newDeal(db, 'cards', 'merchant_processing');
  const fields = { id: deal.id, name: 'Card terminals', amountCents: 100_000_00 };
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.update', { ...fields, product: 'term_loan' }, 1)),
    400,
  );
  const changed = { ...fields, product: 'business_credit_card' };
  assert.equal(run(db, BANKER, 'deal.update', changed, 1).version, 2);
  // A product moved to another pipeline later does not lock the deals that already have it.
  const card = productId(db, 'business_credit_card');
  const move = { id: card, label: 'Business credit card', family: 'cards' };
  const inDeposits = { ...move, pipelineId: pipelineId(db, 'deposits') };
  run(
    db,
    ADMIN,
    'product.update',
    { ...inDeposits, amountMeaning: 'annual_volume', isLending: false },
    1,
  );
  clearChoiceCache(db);
  assert.equal(run(db, BANKER, 'deal.update', { ...changed, name: 'Cards' }, 2).version, 3);
});

test('a lending product shows loan terms and a loan amount; a deposit product does not', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const get = reader(harness, BANKER);
    const deposits = pipelineId(db, 'deposits');
    const form = (await get(`/deals/new?pipeline=${deposits}`)).text;
    assert.match(form, /<option value="deposits" selected>Operating deposits<\/option>/);
    assert.doesNotMatch(form, /value="term_loan"/);
    assert.match(form, /Expected balance/);
    assert.doesNotMatch(form, /Loan terms/);
    assert.match(form, /formmethod="get"\s+formaction="\/deals\/new"/);
    const lending = (await get(`/deals/new?pipeline=${pipelineId(db, 'sba')}`)).text;
    assert.match(lending, /Loan amount/);
    assert.match(lending, /Loan terms/);
    assert.doesNotMatch(lending, /value="deposits"/);
    const saving = newDeal(db, 'deposits', 'deposits');
    const page = (await get(`/deals/${saving.id}`)).text;
    assert.doesNotMatch(page, /<h3>Loan terms<\/h3>/);
    assert.match(page, /Operating deposits <span class="pill">Deposits<\/span>/);
    const loan = newDeal(db, 'sba', 'sba_504');
    const loanPage = (await get(`/deals/${loan.id}`)).text;
    assert.match(loanPage, /<h3>Loan terms<\/h3>/);
    assert.match(loanPage, /SBA 504 <span class="pill">SBA lending<\/span>/);
  } finally {
    harness.server.close();
  }
});

test('the deals list, its CSV and the reports filter and group by product family', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const sba = newDeal(db, 'sba', 'sba_express');
    newDeal(db, 'deposits', 'certificates_of_deposit');
    newDeal(db, 'cards', 'merchant_processing');
    const get = reader(harness, BANKER);
    const list = (await get('/deals?family=sba_lending&owner=')).text;
    assert.match(list, new RegExp(sba.id));
    assert.match(list, /product-tag">SBA Express/);
    assert.doesNotMatch(list, /product-tag">Certificates of deposit/);
    const csv = (await get('/deals.csv?family=deposits&owner=')).text;
    assert.match(csv, /Product,Product family/);
    assert.match(csv, /Certificates of deposit,Deposits/);
    const report = (await get('/reports/pipeline?owner=&family=merchant_services')).text;
    assert.match(report, /Cards and merchant services/);
    const grouped = runBuilder(
      db,
      parseDefinition({
        schemaVersion: 1,
        object: 'deals',
        columns: ['product_family', 'amount'],
        filters: [{ field: 'product_family', op: 'eq', value: 'deposits' }],
        groupBy: 'product_family',
      }),
    );
    assert.deepEqual(
      csvRows(grouped)
        .slice(1)
        .map((row) => row[0]),
      ['Deposits'],
    );
  } finally {
    harness.server.close();
  }
});

test('Settings, Products lists each family; a manager gets the forms but not the families link', async () => {
  const harness = await start();
  try {
    const managed = await reader(harness, MANAGER)('/admin/products');
    assert.equal(managed.status, 200);
    assert.match(managed.text, /Add product/);
    assert.match(managed.text, /\/archive"/);
    assert.doesNotMatch(managed.text, /Edit the families/);
    const page = (await reader(harness, ADMIN)('/admin/products')).text;
    assert.match(page, /Edit the families/);
    for (const family of ['SBA lending', 'Treasury and cash management', 'Merchant services']) {
      assert.match(page, new RegExp(`<h2>${family}`));
    }
    assert.match(page, /Used by concept intake/);
    const pipelines = (await reader(harness, MANAGER)('/admin/pipelines')).text;
    assert.match(pipelines, /Products: SBA 7\(a\), SBA 504, SBA Express/);
  } finally {
    harness.server.close();
  }
});

const MIGRATIONS = join(import.meta.dirname, '../src/db/migrations');

test('the migration keeps every product a deal, loan or goal already had', () => {
  const dir = mkdtempSync(join(tmpdir(), 'product-migrations-'));
  try {
    const files = readdirSync(MIGRATIONS).sort();
    const at = files.findIndex((name) => /^\d{4}_products\.sql$/.test(name));
    for (const file of files.slice(0, at)) {
      copyFileSync(join(MIGRATIONS, file), join(dir, file));
    }
    const db = openDatabase(':memory:');
    migrate(db, dir);
    db.exec(`
      INSERT INTO choice_values (id, list, value, label, position, created_at, updated_at, archived_at)
      VALUES ('cv1', 'product', 'leasing', 'Leasing', 9, 'x', 'x', NULL);
      UPDATE choice_values SET archived_at = '2026-12-01' WHERE list = 'product' AND value = 'equipment';
      INSERT INTO companies (id, legal_name, name_normalized, created_by, created_at, updated_at)
      VALUES ('c1', 'Acme', 'acme', 't', 'x', 'x');`);
    const old = ['term_loan', 'line_of_credit', 'commercial_real_estate', 'equipment', 'sba_7a'];
    const keys = [...old, 'sba_504', 'deposits', 'treasury_management', 'other', 'leasing', 'boat'];
    const stage = db
      .prepare("SELECT id, pipeline_id FROM pipeline_stages WHERE key = 'lead' LIMIT 1")
      .get() as { id: string; pipeline_id: string };
    keys.forEach((key, index) => {
      db.prepare(
        `INSERT INTO deals (id, name, company_id, pipeline_id, stage_id, product, probability_bps,
           stage_entered_at, origin, created_by, created_at, updated_at)
         VALUES (?, ?, 'c1', ?, ?, ?, 0, 'x', 'manual', 't', 'x', 'x')`,
      ).run(`d${index}`, key, stage.pipeline_id, stage.id, key);
    });
    copyFileSync(join(MIGRATIONS, files[at] ?? ''), join(dir, files[at] ?? ''));
    assert.equal(migrate(db, dir), 1);
    const orphans = db
      .prepare('SELECT product FROM deals WHERE product NOT IN (SELECT key FROM products)')
      .all();
    assert.deepEqual(orphans, []);
    const archived = (key: string) =>
      (
        db.prepare('SELECT archived_at FROM products WHERE key = ?').get(key) as {
          archived_at: string | null;
        }
      ).archived_at;
    assert.equal(archived('equipment'), '2026-12-01');
    assert.equal(archived('leasing'), null);
    assert.notEqual(archived('boat'), null);
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM choice_values WHERE list = 'product'").get()?.n,
      0,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { customFields } from '../src/domain/custom-fields.ts';
import { runImport } from '../src/import/run.ts';
import { parseDefinition } from '../src/reports/builder-definition.ts';
import { runBuilder } from '../src/reports/builder-sql.ts';
import { csvRows } from '../src/reports/table.ts';
import { addCompany, pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import { startClient } from './sight-client.ts';

function fieldId(db: DatabaseSync, key: string): string {
  return (
    db.prepare("SELECT id FROM custom_fields WHERE object = 'deal' AND key = ?").get(key) as {
      id: string;
    }
  ).id;
}

function addDeal(db: DatabaseSync, pipeline: string, product: string, name = 'Deal') {
  return run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db, pipeline),
    product,
    name,
  }).id;
}

function stored(db: DatabaseSync, field: string, record: string): string | undefined {
  const row = db
    .prepare('SELECT value FROM custom_values WHERE field_id = ? AND record_id = ?')
    .get(field, record) as { value: string } | undefined;
  return row?.value;
}

test('the SBA fields and treasury services are seeded, limited to their pipelines', () => {
  const db = freshDatabase();
  const rows = db
    .prepare(
      `SELECT f.key, f.kind, f.products, p.key AS pipeline FROM custom_fields f
       JOIN pipelines p ON p.id = f.pipelines WHERE f.object = 'deal' ORDER BY f.position`,
    )
    .all();
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { key: 'sba_guaranty_percent', kind: 'percent', products: null, pipeline: 'sba' },
      { key: 'sba_loan_number', kind: 'text', products: null, pipeline: 'sba' },
      { key: 'sop_version', kind: 'text', products: null, pipeline: 'sba' },
      { key: '504_debenture_amount', kind: 'money', products: 'sba_504', pipeline: 'sba' },
      { key: 'treasury_services', kind: 'multi_choice', products: null, pipeline: 'deposits' },
    ],
  );
  const services = db
    .prepare("SELECT count(*) AS n FROM choice_values WHERE list = 'custom:deal:treasury_services'")
    .get() as { n: number };
  assert.equal(services.n, 6);
});

test('an SBA-only field never appears on a merchant deal; a product change keeps its value', async () => {
  const db = freshDatabase();
  const sba = addDeal(db, 'sba', 'sba_7a', 'Bakery');
  const merchant = addDeal(db, 'cards', 'merchant_processing', 'Diner');
  const web = await startClient(db);
  try {
    const merchantPage = (await web.get(BANKER, `/deals/${merchant}`)).text;
    assert.doesNotMatch(merchantPage, /SBA loan number/);
    const newMerchant = await web.get(
      BANKER,
      `/deals/new?pipeline=${pipelineId(db, 'cards')}&product=merchant_processing`,
    );
    assert.doesNotMatch(newMerchant.text, /SBA loan number/);
    const newSba = await web.get(
      BANKER,
      `/deals/new?pipeline=${pipelineId(db, 'sba')}&product=sba_504`,
    );
    assert.match(newSba.text, /SBA loan number \(SBA lending only\)/);
    assert.match(newSba.text, /504 debenture amount \(SBA lending · SBA 504 only\)/);
    const number = fieldId(db, 'sba_loan_number');
    run(db, BANKER, 'customValue.set', { fieldId: number, recordId: sba, value: 'SBA-0001' });
    assert.match((await web.get(BANKER, `/deals/${sba}`)).text, /<dt>SBA loan number/);
    // Move the deal to a pipeline the field is not for: the value stays, folded away.
    const commercial = pipelineId(db, 'commercial');
    db.prepare('UPDATE deals SET pipeline_id = ?, stage_id = ?, product = ? WHERE id = ?').run(
      commercial,
      stageId(db, commercial, 'lead'),
      'term_loan',
      sba,
    );
    const moved = (await web.get(BANKER, `/deals/${sba}`)).text;
    assert.doesNotMatch(moved, /<dt>SBA loan number/);
    assert.match(moved, /Other saved fields \(1\)/);
    assert.match(moved, /SBA loan number: SBA-0001/);
    assert.equal(stored(db, number, sba), 'SBA-0001');
  } finally {
    web.close();
  }
});

test('pipeline scope: create, required checks and the settings preview', async () => {
  const db = freshDatabase();
  const deposits = pipelineId(db, 'deposits');
  const field = run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label: 'Sweep target',
    kind: 'money',
    required: true,
    pipelines: [deposits],
  }).id;
  assert.equal(
    statusOf(() =>
      run(db, ADMIN, 'customField.create', {
        object: 'company',
        label: 'Tier',
        kind: 'text',
        pipelines: [deposits],
      }),
    ),
    400,
  );
  const scope = { product: 'term_loan', pipelineId: pipelineId(db, 'commercial') };
  assert.ok(!customFields(db, 'deal', false, scope).some((row) => row.id === field));
  const create = (pipeline: string, product: string) =>
    statusOf(() =>
      run(db, BANKER, 'deal.create', {
        companyId: addCompany(db, `${product} Co`),
        pipelineId: pipelineId(db, pipeline),
        product,
        custom: [],
      }),
    );
  assert.equal(create('commercial', 'term_loan'), 0);
  assert.equal(create('deposits', 'deposits'), 400);
  run(
    db,
    ADMIN,
    'customField.relabel',
    {
      id: fieldId(db, 'sba_guaranty_percent'),
      label: 'SBA guaranty percent',
      pipelines: [pipelineId(db, 'sba')],
      products: ['sba_7a', 'sba_504'],
    },
    1,
  );
  const web = await startClient(db);
  try {
    const page = (await web.get(ADMIN, '/admin/custom-fields')).text;
    assert.match(page, /Shows on: SBA lending · SBA 7\(a\), SBA 504/);
    assert.match(page, /Shows on: Deposits and treasury/);
    assert.match(page, /name="pipelines" multiple/);
  } finally {
    web.close();
  }
});

test('percent and several choices store canonically and read back on the record page', async () => {
  const db = freshDatabase();
  const deal = addDeal(db, 'sba', 'sba_7a');
  const percent = fieldId(db, 'sba_guaranty_percent');
  const web = await startClient(db);
  try {
    const saved = await web.post(BANKER, `/custom-values/deal/${deal}`, {
      [`cf_${percent}`]: '75',
    });
    assert.equal(saved.status, 303);
    assert.equal(stored(db, percent, deal), '7500');
    assert.match((await web.get(BANKER, `/deals/${deal}`)).text, /75\.00%/);
    const bad = run.bind(null, db, BANKER, 'customValue.set');
    assert.equal(
      statusOf(() => bad({ fieldId: percent, recordId: deal, value: 'lots' })),
      400,
    );
    const deposit = addDeal(db, 'deposits', 'deposits');
    const services = fieldId(db, 'treasury_services');
    run(db, BANKER, 'customValue.set', {
      fieldId: services,
      recordId: deposit,
      value: 'wire_transfers,ach_origination,ach_origination',
    });
    assert.equal(stored(db, services, deposit), 'ach_origination,wire_transfers');
    const set = (value: string) => () =>
      run(db, BANKER, 'customValue.set', { fieldId: services, recordId: deposit, value });
    assert.equal(statusOf(set('ach_origination,teleportation')), 400);
    const page = (await web.get(BANKER, `/deals/${deposit}`)).text;
    assert.match(page, /ACH origination, Wire transfers/);
    assert.match(page, /name="cf_[^"]+" multiple/);
  } finally {
    web.close();
  }
});

function servicesDeals(db: DatabaseSync) {
  const services = fieldId(db, 'treasury_services');
  const percent = fieldId(db, 'sba_guaranty_percent');
  run(
    db,
    ADMIN,
    'customField.relabel',
    {
      id: services,
      label: 'Treasury services',
      filterable: true,
      showInList: true,
    },
    1,
  );
  run(
    db,
    ADMIN,
    'customField.relabel',
    {
      id: percent,
      label: 'SBA guaranty percent',
      filterable: true,
      showInList: true,
    },
    1,
  );
  const wires = addDeal(db, 'deposits', 'deposits', 'Wires');
  const sweep = addDeal(db, 'deposits', 'deposits', 'Sweeps');
  const sba = addDeal(db, 'sba', 'sba_7a', 'Guaranteed');
  const set = (fieldIdValue: string, recordId: string, value: string) =>
    run(db, BANKER, 'customValue.set', { fieldId: fieldIdValue, recordId, value });
  set(services, wires, 'wire_transfers,positive_pay');
  set(services, sweep, 'sweep_accounts');
  set(percent, sba, '75');
  return { services, percent, wires, sweep, sba };
}

test('new kinds filter the deals list and fill its CSV columns', async () => {
  const db = freshDatabase();
  const { services, percent, wires, sweep, sba } = servicesDeals(db);
  const web = await startClient(db);
  try {
    const byService = (await web.get(BANKER, `/deals?cf_${services}=positive_pay`)).text;
    assert.match(byService, new RegExp(wires));
    assert.doesNotMatch(byService, new RegExp(sweep));
    const byPercent = (await web.get(BANKER, `/deals?cf_${percent}_min=70&cf_${percent}_max=80`))
      .text;
    assert.match(byPercent, new RegExp(sba));
    assert.doesNotMatch(byPercent, new RegExp(wires));
    const csv = (await web.get(BANKER, '/deals.csv')).text;
    assert.match(csv, /Treasury services/);
    assert.match(csv, /"Positive pay, Wire transfers"/);
    assert.match(csv, /75\.00%/);
  } finally {
    web.close();
  }
});

function report(db: DatabaseSync, field: string, filter: Record<string, string>) {
  const definition = parseDefinition({
    schemaVersion: 1,
    object: 'deals',
    columns: ['name', `custom:${field}`],
    filters: [{ field: `custom:${field}`, ...filter }],
  });
  return csvRows(runBuilder(db, definition)).slice(1);
}

test('new kinds are report builder columns and filters', () => {
  const db = freshDatabase();
  const { services, percent } = servicesDeals(db);
  assert.deepEqual(report(db, services, { op: 'contains', value: 'positive' }), [
    ['Wires', 'Positive pay, Wire transfers'],
  ]);
  assert.deepEqual(report(db, percent, { op: 'gte', value: '50' }), [['Guaranteed', '75.00']]);
});

test('an import fills percent and several choices from their labels', () => {
  const db = freshDatabase();
  const add = (label: string, kind: string) =>
    run(db, ADMIN, 'customField.create', { object: 'contact', label, kind }).id;
  const share = add('Ownership share', 'percent');
  const interests = add('Interests', 'multi_choice');
  run(db, ADMIN, 'choice.add', { list: 'custom:contact:interests', label: 'Lending' });
  run(db, ADMIN, 'choice.add', { list: 'custom:contact:interests', label: 'Deposits' });
  const directory = mkdtempSync(join(tmpdir(), 'crm-layouts-'));
  const file = join(directory, 'contacts.csv');
  const header = 'Record ID,First name,Last name,Email,Ownership share,Interests';
  writeFileSync(file, `${header}\n301,Ann,Lee,ann@x.test,51.5%,Deposits; lending\n`);
  const options = {
    system: 'hubspot',
    kind: 'contacts',
    file,
    actor: ADMIN.id,
    reportDir: directory,
  };
  const done = runImport(db, { ...options, commit: true } as never);
  assert.equal(done.summary.created, 1);
  const contact = db.prepare('SELECT id FROM contacts').get() as { id: string };
  assert.equal(stored(db, share, contact.id), '5150');
  assert.equal(stored(db, interests, contact.id), 'deposits,lending');
  writeFileSync(file, `${header}\n302,Bo,Kim,bo@x.test,half,Lending\n`);
  const failed = runImport(db, { ...options, commit: false } as never);
  assert.match(failed.summary.errors[0]?.message ?? '', /Ownership share/);
});

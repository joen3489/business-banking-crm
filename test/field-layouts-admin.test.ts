import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../src/errors.ts';
import { addCompany, pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

function messageOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof AppError) {
      return error.message;
    }
    throw error;
  }
  return '';
}

function underwriting(db: DatabaseSync): string {
  return stageId(db, pipelineId(db), 'underwriting');
}

test('a pipeline hides optional built-in fields; stored values stay, in CSV and history', async () => {
  const db = freshDatabase();
  const commercial = pipelineId(db);
  const hide = (actor = MANAGER, version = 1) =>
    run(db, actor, 'pipeline.hideFields', { id: commercial, hidden: ['expected_close'] }, version);
  assert.equal(
    statusOf(() => hide(BANKER)),
    403,
  );
  const deal = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, 'Hidden Co'),
    pipelineId: commercial,
    product: 'term_loan',
    name: 'Hidden close',
    expectedCloseOn: '2027-03-31',
  }).id;
  hide();
  const audit = db
    .prepare("SELECT after_json FROM audit_log WHERE command = 'pipeline.hideFields'")
    .get() as { after_json: string };
  assert.match(audit.after_json, /"hidden_fields":"expected_close"/);
  const web = await startClient(db);
  try {
    const form = (await web.get(BANKER, `/deals/new?pipeline=${commercial}&product=term_loan`))
      .text;
    assert.doesNotMatch(form, /name="expectedCloseOn"/);
    const page = (await web.get(BANKER, `/deals/${deal}`)).text;
    assert.doesNotMatch(page, /<dt>Expected close/);
    assert.match(page, /<input type="hidden" name="expectedCloseOn" value="2027-03-31" \/>/);
    const saved = await web.post(BANKER, `/deals/${deal}/update`, {
      name: 'Renamed',
      product: 'term_loan',
      amountDollars: '',
      expectedCloseOn: '2027-03-31',
      expectedVersion: '1',
    });
    assert.equal(saved.status, 303);
    const row = db.prepare('SELECT name, expected_close_on FROM deals WHERE id = ?').get(deal);
    assert.deepEqual({ ...row }, { name: 'Renamed', expected_close_on: '2027-03-31' });
    assert.match((await web.get(BANKER, '/deals.csv')).text, /2027-03-31/);
    const settings = (await web.get(MANAGER, '/admin/pipelines')).text;
    assert.match(settings, /Fields \(1 hidden\)/);
    assert.match(settings, /name="hide_expected_close"\s+checked/);
  } finally {
    web.close();
  }
});

test('a field a stage requires cannot be hidden or archived; the message names the stage', () => {
  const db = freshDatabase();
  const field = run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label: 'Appraisal ordered',
    kind: 'yes_no',
  }).id;
  run(db, MANAGER, 'pipeline.setStageRule', { stageId: underwriting(db), field: 'expected_close' });
  run(db, MANAGER, 'pipeline.setStageRule', {
    stageId: underwriting(db),
    field: `custom:${field}`,
  });
  const hidden = messageOf(() =>
    run(db, MANAGER, 'pipeline.hideFields', { id: pipelineId(db), hidden: ['expected_close'] }, 1),
  );
  assert.match(hidden, /Expected close is required to enter Underwriting \(Commercial lending\)/);
  // Another pipeline has no such rule, so it may hide the field.
  run(db, MANAGER, 'pipeline.hideFields', { id: pipelineId(db, 'sba'), hidden: ['next_step'] }, 1);
  const archived = messageOf(() => run(db, ADMIN, 'customField.archive', { id: field }, 1));
  assert.match(archived, /Appraisal ordered is required to enter Underwriting/);
  assert.equal(
    statusOf(() =>
      run(db, MANAGER, 'pipeline.hideFields', { id: pipelineId(db), hidden: ['color'] }, 1),
    ),
    400,
  );
});

test('delete is refused while values, saved reports or saved views use the field', async () => {
  const db = freshDatabase();
  const add = (label: string) =>
    run(db, ADMIN, 'customField.create', { object: 'deal', label, kind: 'choice' }).id;
  const held = add('Held');
  const reported = add('Reported');
  const viewed = add('Viewed');
  const unused = add('Unused');
  run(db, ADMIN, 'choice.add', { list: 'custom:deal:unused', label: 'Gold' });
  const deal = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: pipelineId(db),
    product: 'term_loan',
  }).id;
  run(db, ADMIN, 'choice.add', { list: 'custom:deal:held', label: 'Yes' });
  run(db, BANKER, 'customValue.set', { fieldId: held, recordId: deal, value: 'yes' });
  run(db, BANKER, 'report.save', {
    name: 'Uses reported',
    shared: false,
    definition: { schemaVersion: 1, object: 'deals', columns: ['name', `custom:${reported}`] },
  });
  run(db, BANKER, 'savedView.create', { list: 'deals', name: 'Viewed', query: `cf_${viewed}=x` });
  const remove = (id: string) => () => run(db, ADMIN, 'customField.delete', { id }, 1);
  assert.match(messageOf(remove(held)), /Held cannot be deleted\. Records hold values/);
  assert.match(messageOf(remove(reported)), /A saved report uses it\. Archive it instead/);
  assert.match(messageOf(remove(viewed)), /A saved view filters on it/);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'customField.delete', { id: unused }, 1)),
    403,
  );
  const web = await startClient(db);
  try {
    const page = (await web.get(ADMIN, '/admin/custom-fields')).text;
    assert.match(page, /Can't delete: Records hold values for it\. Archive it instead\./);
    assert.match(page, new RegExp(`/admin/custom-fields/${unused}/delete`));
    const deleted = await web.post(ADMIN, `/admin/custom-fields/${unused}/delete`, {
      expectedVersion: '1',
    });
    assert.equal(deleted.status, 303);
  } finally {
    web.close();
  }
  assert.equal(db.prepare('SELECT 1 FROM custom_fields WHERE id = ?').get(unused), undefined);
  const audit = db
    .prepare("SELECT before_json, after_json FROM audit_log WHERE command = 'customField.delete'")
    .get() as { before_json: string; after_json: string | null };
  const definition = JSON.parse(audit.before_json) as Record<string, unknown>;
  assert.equal(definition.label, 'Unused');
  assert.equal(definition.kind, 'choice');
  assert.equal(definition.choices, 'Gold');
  assert.equal(audit.after_json, null);
});

test('sight: a multi-choice filter and saved fields never reveal another team’s deal', async () => {
  const fixture = buildTeams();
  const { db, deals, actors } = fixture;
  const services = (
    db.prepare("SELECT id FROM custom_fields WHERE key = 'treasury_services'").get() as {
      id: string;
    }
  ).id;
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
  db.prepare(
    `INSERT INTO custom_values (object, record_id, field_id, value, updated_at, version)
     VALUES ('deal', ?, ?, 'lockbox', '2026-12-09T00:00:00.000Z', 1)`,
  ).run(deals.east, services);
  const web = await startClient(db);
  try {
    const list = (await web.get(actors.northBanker, `/deals?cf_${services}=lockbox`)).text;
    assert.doesNotMatch(list, /East deal/);
    assert.doesNotMatch((await web.get(actors.northBanker, '/deals.csv')).text, /Lockbox/);
    assert.equal((await web.get(actors.northBanker, `/deals/${deals.east}`)).status, 404);
    const own = (await web.get(actors.eastBanker, `/deals/${deals.east}`)).text;
    assert.match(own, /Treasury services: Lockbox/);
  } finally {
    web.close();
  }
});

test('sections group fields on record pages; Up and Down stay within a section', async () => {
  const db = freshDatabase();
  const add = (label: string, section?: string) =>
    run(db, ADMIN, 'customField.create', { object: 'company', label, kind: 'text', section }).id;
  const plain = add('Website note');
  const first = add('Lockbox number', 'Treasury setup');
  const second = add('Sweep account', 'Treasury setup');
  const other = add('Board seat', 'Governance');
  const positions = () =>
    (
      db
        .prepare("SELECT label FROM custom_fields WHERE object = 'company' ORDER BY position")
        .all() as { label: string }[]
    ).map((row) => row.label);
  run(db, ADMIN, 'customField.move', { id: second, direction: 'up' }, 1);
  assert.deepEqual(positions(), ['Website note', 'Sweep account', 'Lockbox number', 'Board seat']);
  // The first field of a section cannot move past its section's edge.
  assert.equal(
    statusOf(() => run(db, ADMIN, 'customField.move', { id: second, direction: 'up' }, 2)),
    409,
  );
  run(db, ADMIN, 'customField.relabel', { id: other, label: 'Board seat', section: '' }, 1);
  const company = addCompany(db, 'Sectioned Co');
  run(db, BANKER, 'customValue.set', { fieldId: first, recordId: company, value: 'LB-1' });
  const web = await startClient(db);
  try {
    const page = (await web.get(BANKER, `/companies/${company}`)).text;
    const heading = page.indexOf('<h3 class="field-section">Treasury setup</h3>');
    assert.ok(heading > 0, 'the section has a heading');
    assert.ok(page.indexOf('<dt>Website note') < heading, 'fields outside a section come first');
    assert.ok(page.indexOf('<dt>Board seat') < heading, 'a cleared section joins the plain list');
    assert.ok(page.indexOf('<dt>Lockbox number') > heading);
    const settings = (await web.get(ADMIN, '/admin/custom-fields')).text;
    assert.match(settings, /Section: Treasury setup/);
    const deal = run(db, BANKER, 'deal.create', {
      companyId: company,
      pipelineId: pipelineId(db, 'sba'),
      product: 'sba_7a',
    }).id;
    assert.match((await web.get(BANKER, `/deals/${deal}`)).text, /field-section">SBA details/);
  } finally {
    web.close();
  }
  run(db, ADMIN, 'customField.delete', { id: plain }, 1);
  assert.equal(db.prepare('SELECT 1 FROM custom_fields WHERE id = ?').get(plain), undefined);
});

test('a relationship pipeline offers no requested amount or loan terms to hide', async () => {
  const db = freshDatabase();
  const relationships = (
    db.prepare("SELECT id FROM pipelines WHERE kind = 'relationship'").get() as { id: string }
  ).id;
  const hide = (hidden: string[]) => () =>
    run(db, MANAGER, 'pipeline.hideFields', { id: relationships, hidden }, 1);
  assert.equal(statusOf(hide(['loan_terms'])), 400);
  assert.equal(statusOf(hide(['next_step'])), 0);
  const web = await startClient(db);
  try {
    const page = (await web.get(MANAGER, '/admin/pipelines')).text;
    assert.match(page, /name="hide_next_step"/);
    const card = page.slice(page.indexOf(`fields-${relationships}`));
    assert.doesNotMatch(card.slice(0, card.indexOf('Save fields')), /hide_loan_terms/);
  } finally {
    web.close();
  }
});

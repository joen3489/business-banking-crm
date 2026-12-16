import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredDateOf, configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { ADMIN, MANAGER, freshDatabase } from './helpers.ts';
import { databaseWithBankers, importFile, tempCsv } from './import-fixtures.ts';
import { csvLines, reader, start } from './reports-harness.ts';

const WIDE = 'from=2000-01-01&to=2099-12-31';

test('a company, contact and deal keep the source Create Date as created_at', () => {
  const db = databaseWithBankers();
  importFile(db, 'consultant-companies2.csv', 'companies', true);
  const created = (key: string) =>
    (
      db
        .prepare(
          `SELECT c.created_at AS at FROM companies c JOIN source_records s ON s.id = c.source_record_id
           WHERE s.source_key = ?`,
        )
        .get(`company:${key}`) as { at: string }
    ).at;
  assert.equal(created('9001'), '2023-01-04T15:12:00.000Z');
  assert.equal(created('9002'), '2023-06-01T12:00:00.000Z');
  const now = Date.now();
  assert.ok(now - Date.parse(created('9003')) < 60_000, 'a row without the date keeps import time');
  const batchAudit = db
    .prepare("SELECT min(at) AS at FROM audit_log WHERE record_type = 'company'")
    .get() as {
    at: string;
  };
  assert.ok(
    now - Date.parse(batchAudit.at) < 60_000,
    'the audit log still records the import time',
  );
  const contacts = tempCsv(
    [
      'Record ID,First Name,Email,Associated Company IDs,Create Date',
      '7001,Renata,r@x.example,9001,2022-05-06',
    ].join('\n'),
  );
  importFile(db, contacts, 'contacts', true);
  const contact = db.prepare('SELECT created_at FROM contacts').get() as { created_at: string };
  assert.equal(contact.created_at, '2022-05-06T12:00:00.000Z');
  const deals = tempCsv(
    [
      'Record ID,Deal name,Pipeline,Deal stage,Associated Company IDs,Create Date',
      '5001,Old deal,Commercial lending,Underwriting,9001,2021-03-04 08:30',
    ].join('\n'),
  );
  importFile(db, deals, 'deals', true);
  const deal = db.prepare('SELECT created_at FROM deals').get() as { created_at: string };
  assert.equal(deal.created_at, '2021-03-04T13:30:00.000Z');
});

test('the conversion report counts imported deals by source created date and closing days', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    importFile(db, tempCsv('Record ID,Company name\n9001,Harborview\n'), 'companies', true);
    const deals = tempCsv(
      [
        'Record ID,Deal name,Pipeline,Deal stage,Amount,Close Date,Associated Company IDs,Create Date',
        '1,Won deal,Sales Pipeline,Closed Won,100k,2023-02-03,9001,2023-01-04',
        '2,Open deal,Commercial lending,Underwriting,,,9001,2023-01-10',
        '3,No date,Commercial lending,Lead,,,9001,',
      ].join('\n'),
    );
    const result = importFile(db, deals, 'deals', true);
    assert.deepEqual(result.summary.errors, []);
    const get = reader(harness, MANAGER);
    const year = csvLines(
      (await get('/reports/conversion.csv?from=2023-01-01&to=2023-12-31')).text,
    );
    const row = year.find((cells) => cells[0] === 'Commercial lending') ?? [];
    // created, won, lost, win rate %, average days, median days
    assert.deepEqual([row[1], row[2], row[3], row[5]], ['2', '1', '0', '30']);
    const thisYear = `${configuredToday().slice(0, 4)}-01-01`;
    const now = csvLines(
      (await get(`/reports/conversion.csv?from=${thisYear}&to=2099-12-31`)).text,
    );
    assert.equal(now.find((cells) => cells[0] === 'Commercial lending')?.[1], '1');
  } finally {
    harness.server.close();
  }
});

test('the cycle time report counts days in stage from the source created date', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    importFile(db, tempCsv('Record ID,Company name\n9001,Harborview\n'), 'companies', true);
    const started = addDays(configuredToday(), -40);
    const deals = tempCsv(
      [
        'Record ID,Deal name,Pipeline,Deal stage,Associated Company IDs,Create Date',
        `1,Slow deal,Commercial lending,Underwriting,9001,${started}`,
      ].join('\n'),
    );
    assert.deepEqual(importFile(db, deals, 'deals', true).summary.errors, []);
    const csv = csvLines((await reader(harness, MANAGER)(`/reports/cycle-time.csv?${WIDE}`)).text);
    const stage = (name: string) =>
      csv.find((cells) => cells[0] === 'Commercial lending' && cells[1] === name);
    assert.equal(stage('Underwriting')?.[2], '1');
    assert.ok(
      Number(stage('Underwriting')?.[3]) >= 40,
      `days in Underwriting: ${stage('Underwriting')?.[3]}`,
    );
    assert.equal(Number(stage('Lead')?.[3]), 0);
  } finally {
    harness.server.close();
  }
});

test('a Create Date that is not a date is a row error naming the column', () => {
  const db = freshDatabase();
  const file = tempCsv('Record ID,Company name,Create Date\n1,Acme,last year\n');
  const result = importFile(db, file, 'companies');
  assert.match(result.summary.errors[0]?.message ?? '', /Create Date: "last year" is not a date/);
  assert.equal(ADMIN.id, 'test-admin');
});

test('a date-only Create Date stays on its calendar day in a negative-offset time zone', () => {
  const previous = process.env.CRM_TIME_ZONE;
  process.env.CRM_TIME_ZONE = 'Pacific/Honolulu';
  try {
    const db = databaseWithBankers();
    const file = tempCsv('Record ID,Company name,Create Date\n9101,Kestrel Test Co,2025-03-14\n');
    importFile(db, file, 'companies', true);
    const row = db.prepare('SELECT created_at FROM companies').get() as { created_at: string };
    assert.equal(configuredDateOf(row.created_at), '2025-03-14');
  } finally {
    if (previous === undefined) {
      delete process.env.CRM_TIME_ZONE;
    } else {
      process.env.CRM_TIME_ZONE = previous;
    }
  }
});

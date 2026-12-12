import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { runImport } from '../src/import/run.ts';
import { ADMIN, count, freshDatabase, run } from './helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'crm-merge-import-'));
const HEADER =
  'Record ID,Company name,Domain,Phone,City,State,Postal code,Industry,Annual revenue,Number of employees,Company owner email,Tax ID\n';

function importRows(db: DatabaseSync, name: string, rows: string[]) {
  const file = join(dir, name);
  writeFileSync(file, HEADER + rows.join('\n') + '\n');
  return runImport(db, {
    system: 'hubspot',
    kind: 'companies',
    file,
    commit: true,
    actor: ADMIN.id,
    reportDir: dir,
  });
}

function idOf(db: DatabaseSync, key: string): string {
  const row = db
    .prepare(
      'SELECT id FROM companies WHERE source_record_id IN (SELECT id FROM source_records WHERE source_key = ?)',
    )
    .get(`company:${key}`) as { id: string };
  return row.id;
}

test('a re-import row for a merged-away company updates the survivor and creates nothing', () => {
  const db = freshDatabase();
  importRows(db, 'one.csv', [
    '9001,"Harborview Marine Supply, LLC",,,Cleveland,OH,,,,,,',
    '9002,Harborview Marine Supply LLC,,,Cleveland,OH,,,,,,',
  ]);
  const [survivor, loser] = [idOf(db, '9001'), idOf(db, '9002')];
  const done = run(db, ADMIN, 'company.merge', { survivorId: survivor, loserId: loser }, 1);
  assert.equal(done.id, survivor);
  const sources = db
    .prepare("SELECT record_id FROM source_records WHERE source_key = 'company:9002'")
    .get() as { record_id: string };
  assert.equal(sources.record_id, survivor);
  const before = count(db, 'companies');
  const result = importRows(db, 'two.csv', [
    '9001,"Harborview Marine Supply, LLC",,,Cleveland,OH,,,,,,',
    '9002,Harborview Marine Supply LLC,,,Lakewood,OH,,,,,,',
  ]);
  assert.equal(result.summary.created, 0);
  assert.equal(count(db, 'companies'), before);
  const city = (id: string) =>
    (db.prepare('SELECT city FROM companies WHERE id = ?').get(id) as { city: string }).city;
  assert.equal(city(survivor), 'Lakewood');
  assert.equal(city(loser), 'Cleveland');
  assert.equal(result.summary.updated, 1);
});

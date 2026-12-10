import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import {
  backupFileName,
  checkCopy,
  chooseKeepers,
  rotateBackups,
  runBackup,
} from '../src/ops/backup.ts';

function liveDatabase(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'crm-backup-'));
  const path = join(dir, 'live.db');
  const db = openDatabase(path);
  migrate(db);
  db.close();
  return { dir, path };
}

test('a backup is a readable copy that passes integrity_check', async () => {
  const { dir, path } = liveDatabase();
  const moment = new Date('2026-03-04T02:30:00Z');
  const result = await runBackup(path, join(dir, 'copies'), () => moment);
  assert.equal(result.path, join(dir, 'copies', 'workspace-20260304-023000.db'));
  assert.deepEqual(checkCopy(result.path), []);
  const copy = new DatabaseSync(result.path, { readOnly: true });
  const found = copy.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'users'").get();
  copy.close();
  assert.equal((found as { n: number }).n, 1);
  assert.deepEqual(readdirSync(join(dir, 'copies')), ['workspace-20260304-023000.db']);
});

test('a source that is not a database is refused and leaves no copy behind', async () => {
  const { dir } = liveDatabase();
  const broken = join(dir, 'broken.db');
  writeFileSync(broken, 'this is not a database file at all');
  await assert.rejects(runBackup(broken, join(dir, 'copies')));
  const copies = readdirSync(join(dir, 'copies')).filter((name) => name.startsWith('workspace-'));
  assert.deepEqual(copies, []);
});

function nightlyNames(days: number, start: string): string[] {
  const first = new Date(`${start}T02:00:00Z`).getTime();
  return Array.from({ length: days }, (_, index) =>
    backupFileName(new Date(first + index * 86_400_000)),
  );
}

test('rotation keeps 14 daily copies and 8 weekly copies', () => {
  const names = nightlyNames(120, '2026-01-01');
  const keepers = chooseKeepers(names);
  const newest14 = names.slice(-14);
  for (const name of newest14) {
    assert.ok(keepers.has(name));
  }
  const olderKept = [...keepers].filter((name) => !newest14.includes(name));
  assert.ok(olderKept.length >= 5 && olderKept.length <= 8, `weekly extras: ${olderKept.length}`);
  assert.ok(keepers.size <= 22);
  assert.ok(!keepers.has(names[0] as string));
});

test('rotation keeps the newest copy of a day that has two and ignores other files', () => {
  const names = [
    'workspace-20260301-010000.db',
    'workspace-20260301-230000.db',
    'notes.txt',
    'workspace-20260301-230000.db.partial',
  ];
  assert.deepEqual([...chooseKeepers(names)], ['workspace-20260301-230000.db']);
});

test('forty nightly runs on a fake clock leave a bounded set and never touch other files', async () => {
  const { dir, path } = liveDatabase();
  const copies = join(dir, 'copies');
  let day = 0;
  const clock = () => new Date(Date.UTC(2026, 0, 1 + day, 2, 0, 0));
  for (day = 0; day < 40; day += 1) {
    await runBackup(path, copies, clock);
    writeFileSync(join(copies, 'README.txt'), 'keep me');
  }
  assert.deepEqual(rotateBackups(copies), []);
  const left = readdirSync(copies).filter((name) => name.endsWith('.db'));
  assert.ok(left.length >= 14 && left.length <= 22, `kept ${left.length}`);
  assert.ok(readdirSync(copies).includes('README.txt'));
  day = 39;
  assert.ok(left.includes(backupFileName(clock())));
});

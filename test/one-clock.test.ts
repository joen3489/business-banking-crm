import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ADMIN, freshDatabase } from './helpers.ts';
import { crawl, buildTeams } from './sight-harness.ts';

const STAMP = '2026-12-12T15:40:00.000Z';
/** The page without attribute values, so only what a reader sees is checked. */
function readable(page: string): string {
  return page.replace(/"[^"]*"/g, '""');
}

const TEN_FORTY = /Dec 12(, \d{4})?, 10:40 AM/g;

test('a deal page shows the same clock time in its timeline and its Changes card', async () => {
  const { db, actors, deals } = buildTeams();
  db.prepare(
    `INSERT INTO deal_events (deal_id, kind, status, actor_id, human, at)
     VALUES (?, 'created', 'open', ?, 1, ?)`,
  ).run(deals.north, actors.northBanker.id, STAMP);
  db.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json)
     VALUES (?, ?, 'banker', 'deal.update', 'deal', ?, ?, ?)`,
  ).run(
    STAMP,
    actors.northBanker.id,
    deals.north,
    JSON.stringify({ name: 'North deal', amount_cents: 100_000 }),
    JSON.stringify({ name: 'North deal', amount_cents: 250_000 }),
  );
  const path = `/deals/${deals.north}?show=all`;
  const page = (await crawl(db, actors.northBanker, [path]))[path]!;
  assert.equal(page.status, 200);
  assert.equal((page.text.match(TEN_FORTY) ?? []).length, 2, 'timeline and Changes card');
  assert.match(page.text, new RegExp(`<time datetime="${STAMP}">`));
  assert.doesNotMatch(readable(page.text), /15:40|2026-12-12 /);
  assert.match(page.text, /Times are Eastern/);
});

test('the Users and Imports pages use the same clock', async () => {
  const db = freshDatabase();
  db.prepare("UPDATE users SET last_sign_in_at = ? WHERE id = 'test-admin'").run(STAMP);
  db.prepare(
    `INSERT INTO import_batches (id, label, source_dir_name, status, started_at, actor_id)
     VALUES ('batch-1', 'hubspot companies', 'hubspot', 'dry_run', ?, ?)`,
  ).run(STAMP, ADMIN.id);
  const pages = await crawl(db, ADMIN, ['/admin/users', '/admin/imports', '/admin/audit']);
  for (const path of ['/admin/users', '/admin/imports']) {
    assert.equal(pages[path]!.status, 200, path);
    assert.match(pages[path]!.text, /Dec 12(, \d{4})?, 10:40 AM/, path);
    assert.doesNotMatch(readable(pages[path]!.text), /15:40|2026-12-12 /, path);
  }
  assert.match(pages['/admin/audit']!.text, /Times are Eastern/);
});

const ALLOWED: Record<string, string[]> = {
  // Hidden form values and stored keys, never shown to a reader.
  'activity-new.ts': ['utcToLocalInput(new Date().toISOString())'],
  'timeline-forms.ts': ['utcToLocalInput(new Date().toISOString())'],
  'timeline.ts': ['const nowStamp = new Date().toISOString();'],
  'prep-data.ts': ['.all(new Date().toISOString(), companyId'],
  'goals.ts': ["toLocaleString('en-US'"], // a month name for a period, not a timestamp
  'calendar.ts': ['from.toISOString()', '.toISOString(),', 'to.toISOString())'],
};

test('page modules never format a timestamp by hand', () => {
  const dir = new URL('../src/http/pages/', import.meta.url);
  const risky = /toISOString\(|\.slice\(0, ?(10|16|19)\)|replace\('T'|toLocale|DateTimeFormat/;
  const found: string[] = [];
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.ts'))) {
    const lines = readFileSync(new URL(name, dir), 'utf8').split('\n');
    lines.forEach((line, index) => {
      const allowed = (ALLOWED[name] ?? []).some((fragment) => line.includes(fragment));
      if (risky.test(line) && !allowed) {
        found.push(`${name}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(found, []);
});

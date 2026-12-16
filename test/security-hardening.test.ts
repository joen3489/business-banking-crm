import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { sameSitePath } from '../src/auth/entra.ts';
import { screenInput } from '../src/commands/screen.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { assertDemoDatabase, buildDemoDatabase } from '../src/demo/build.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { auditFilterChoices } from '../src/http/audit-data.ts';
import { createApp } from '../src/http/app.ts';
import { sweepImportFiles } from '../src/import/uploads.ts';
import { errorSummary } from '../src/ops/log-error.ts';
import { companyPath } from '../src/http/paths.ts';
import { ADMIN, freshDatabase, statusOf } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { buildWorld } from './sight-world.ts';

const SSN = '123-45-6789';

test('M3: a folder link to any site but SharePoint or OneDrive is refused through the API, and an old one gets no button', async () => {
  const world = buildWorld();
  const client = await startClient(world.db);
  const banker = world.actors.northBanker;
  try {
    const link = (webUrl: string, driveId = 'b!drive-1') =>
      client.command(banker, {
        command: 'recordFolder.link',
        idempotencyKey: `link-${webUrl}-${driveId}`,
        input: {
          object: 'company',
          recordId: world.companyId,
          driveId,
          itemId: '01ABCDEF',
          name: 'Planted',
          webUrl,
        },
      });
    const hostile = await link('https://evil.example/login');
    assert.equal(hostile.status, 400);
    assert.match(hostile.text, /SharePoint or OneDrive/);
    assert.equal((await link('https://contoso.sharepoint.com.evil.example/x')).status, 400);
    assert.equal((await link('https://contoso-my.sharepoint.com/x', 'my SSN is here')).status, 400);
    assert.equal((await link('https://contoso-my.sharepoint.com/personal/x')).status, 200);
    world.db
      .prepare(
        "UPDATE record_folders SET web_url = 'https://evil.example/old' WHERE name = 'Planted'",
      )
      .run();
    const page = await client.get(banker, companyPath(world.companyId));
    assert.doesNotMatch(page.text, /evil\.example/);
  } finally {
    client.close();
  }
});

test('L4: the email log and the file timeline note cannot be posted to the JSON API', async () => {
  const world = buildWorld();
  const client = await startClient(world.db);
  try {
    for (const command of ['email.logSent', 'fileActivity.log']) {
      const reply = await client.command(world.actors.northBanker, {
        command,
        idempotencyKey: `api-${command}`,
        input: {},
      });
      assert.equal(reply.status, 403, command);
    }
  } finally {
    client.close();
  }
});

test('M5: the daily sweep deletes uploads after a day, and reports and failed rows after a week', () => {
  const folder = mkdtempSync(join(tmpdir(), 'crm-import-sweep-'));
  const before = process.env.CRM_IMPORT_DIR;
  process.env.CRM_IMPORT_DIR = folder;
  try {
    const db = freshDatabase();
    const now = Date.parse('2026-12-16T12:00:00Z');
    const insert = db.prepare(
      `INSERT INTO import_uploads
         (batch_id, kind, file_name, stored_path, file_sha256, mappings_sha256, uploaded_by, created_at)
       VALUES (?, 'companies', 'a.csv', ?, 'x', 'x', 'test-admin', ?)`,
    );
    const uploadAt = (name: string, hoursAgo: number) => {
      const directory = join(folder, 'uploads', name);
      mkdirSync(directory, { recursive: true });
      const path = join(directory, 'a.csv');
      writeFileSync(path, `ssn,${SSN}\n`);
      db.prepare(
        `INSERT INTO import_batches (id, label, source_dir_name, started_at, status, actor_id)
         VALUES (?, 'x', 'x', 'x', 'dry_run', 'test-admin')`,
      ).run(`${name}-batch`);
      insert.run(`${name}-batch`, path, new Date(now - hoursAgo * 3_600_000).toISOString());
      return path;
    };
    const stale = uploadAt('stale', 25);
    const fresh = uploadAt('fresh', 2);
    const fileAt = (name: string, daysAgo: number) => {
      const path = join(folder, name);
      writeFileSync(path, 'x');
      const when = (now - daysAgo * 86_400_000) / 1000;
      utimesSync(path, when, when);
      return path;
    };
    const id = '11111111-2222-4333-8444-555555555555';
    const oldFailed = fileAt(`${id}-failed-rows.csv`, 8);
    const oldReport = fileAt(`${id}.json`, 8);
    const newFailed = fileAt(`${id.replace('1111', '9999')}-failed-rows.csv`, 1);
    const unrelated = fileAt('notes.txt', 30);
    sweepImportFiles(db, now);
    assert.equal(existsSync(stale), false);
    assert.equal(existsSync(fresh), true);
    assert.equal(existsSync(oldFailed), false);
    assert.equal(existsSync(oldReport), false);
    assert.equal(existsSync(newFailed), true);
    assert.equal(existsSync(unrelated), true);
  } finally {
    if (before === undefined) {
      delete process.env.CRM_IMPORT_DIR;
    } else {
      process.env.CRM_IMPORT_DIR = before;
    }
    rmSync(folder, { recursive: true, force: true });
  }
});

test('L2: demo mode refuses a database with real staff, and the rebuild will not delete it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'crm-demo-guard-'));
  try {
    const path = join(folder, 'crm.db');
    const real = openDatabase(path);
    migrate(real);
    real
      .prepare(
        `INSERT INTO users (id, email, display_name, role, status, entra_oid, created_at, updated_at)
         VALUES ('u', 'staff@cu.example', 'Staff', 'admin', 'active', 'real-oid', 'x', 'x')`,
      )
      .run();
    assert.throws(() => assertDemoDatabase(real, path), /not demo users/);
    real.close();
    await assert.rejects(() => buildDemoDatabase(path), /not demo users/);
    assert.ok(existsSync(path));
    const demoPath = join(folder, 'demo.db');
    await buildDemoDatabase(demoPath);
    await buildDemoDatabase(demoPath);
    const demo = openDatabase(demoPath);
    assert.doesNotThrow(() => assertDemoDatabase(demo, demoPath));
    demo.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('L3: return paths refuse control characters, a second slash and a backslash', async () => {
  for (const hostile of ['/\t/evil.example', '//evil.example', '/\\evil.example', '/a\nb', 'x']) {
    assert.equal(sameSitePath(hostile), '/', JSON.stringify(hostile));
  }
  assert.equal(sameSitePath('/companies?q=a%20b'), '/companies?q=a%20b');
  assert.equal(sameSitePath('//x', '/tasks'), '/tasks');
  const world = buildWorld();
  const client = await startClient(world.db);
  try {
    const reply = await client.post(world.actors.northBanker, '/me/theme', {
      theme: 'dark',
      returnTo: '/\t/evil.example',
    });
    assert.equal(reply.location, '/');
  } finally {
    client.close();
  }
});

test('L5: the sensitive-number screen reads free text under id-like names, and skips only real ids', () => {
  const refused = (input: unknown) => statusOf(() => screenInput('note.any', input));
  assert.equal(refused({ referenceId: `SSN ${SSN}` }), 400);
  assert.equal(refused({ sourceUrl: `call me, SSN ${SSN}` }), 400);
  assert.equal(refused({ driveId: `SSN ${SSN}` }), 400);
  assert.equal(refused({ contactEmail: `ssn ${SSN}` }), 400);
  assert.doesNotThrow(() =>
    screenInput('note.any', {
      companyId: '0f8fad5b-d9cb-469f-a165-70867728950e',
      driveId: 'b!Xy-9_12',
      webUrl: 'https://contoso.sharepoint.com/sites/a/123456789',
      email: 'pat@cu.example',
      loanNumber: '123456789',
    }),
  );
});

test('L6: the server log keeps an error name, message and frames, never its other properties', () => {
  const error = Object.assign(new Error('Bad thing'), { body: `password=hunter2 ${SSN}` });
  const summary = errorSummary(error);
  assert.match(summary, /^Error: Bad thing/);
  assert.doesNotMatch(summary, /hunter2|123-45/);
  assert.equal(errorSummary('a string'), 'string');
});

test('L7: /healthz answers only ok to the outside, and the full report to a check on the server', async () => {
  const db = freshDatabase();
  const server = createApp(db, 'local');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const inside = (await (await fetch(`${base}/healthz`)).json()) as Record<string, unknown>;
    assert.ok('migrations' in inside && 'version' in inside);
    const outside = await fetch(`${base}/healthz`, {
      headers: { 'x-forwarded-for': '203.0.113.4' },
    });
    assert.equal(outside.status, 200);
    assert.deepEqual(await outside.json(), { ok: true });
  } finally {
    server.close();
  }
});

test('L8: member pages, prep sheets and stored mail messages are logged as record views', async () => {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  const admin = db
    .prepare("SELECT id, display_name AS name FROM users WHERE role = 'admin'")
    .get() as {
    id: string;
    name: string;
  };
  const actor = { id: admin.id, name: admin.name, role: 'admin' as const };
  const member = db.prepare('SELECT id FROM memberships LIMIT 1').get() as { id: string };
  const company = db.prepare('SELECT id FROM companies LIMIT 1').get() as { id: string };
  const message = db
    .prepare('SELECT id FROM activities WHERE mail_message_id IS NOT NULL LIMIT 1')
    .get() as { id: string };
  const client = await startClient(db);
  try {
    for (const path of [
      `/members/${member.id}`,
      `/companies/${company.id}/prep`,
      `/activities/${message.id}/message`,
    ]) {
      assert.equal((await client.get(actor, path)).status, 200, path);
    }
    const rows = db
      .prepare('SELECT record_type, record_id FROM record_views WHERE user_id = ? ORDER BY id')
      .all(actor.id) as { record_type: string; record_id: string }[];
    assert.deepEqual(
      rows.map((row) => [row.record_type, row.record_id]),
      [
        ['membership', member.id],
        ['company', company.id],
        ['activity', message.id],
      ],
    );
  } finally {
    client.close();
  }
});

test('Info: the audit filter lists name only commands and record types the viewer may see', () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  db.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json)
     VALUES ('2026-12-01T00:00:00Z', ?, 'banker', 'deal.walledOnly', 'deal', ?, NULL, '{}')`,
  ).run(actors.eastBanker.id, work.east.deal);
  const north = auditFilterChoices(db, actors.northManager);
  assert.ok(north.commands !== null);
  assert.ok(!north.commands.includes('deal.walledOnly'));
  const admin = auditFilterChoices(db, ADMIN);
  assert.equal(admin.commands, null);
  assert.ok(admin.types.includes('deal'));
});

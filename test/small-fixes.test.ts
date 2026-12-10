import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { LOCAL_CSRF_TOKEN } from '../src/auth/actor.ts';
import { createApp } from '../src/http/app.ts';
import { planEnrollment } from '../src/sequences/plan.ts';
import { ANALYST, BANKER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';

function bouncingContact() {
  const db = freshDatabase();
  const contact = run(db, BANKER, 'contact.create', {
    firstName: 'Pat',
    lastName: 'Owner',
    email: 'pat@acme.example',
  }).id;
  db.prepare(
    "UPDATE contact_methods SET bounced_at = '2026-01-01T00:00:00Z' WHERE contact_id = ? AND kind = 'email'",
  ).run(contact);
  const method = db
    .prepare('SELECT id, version FROM contact_methods WHERE contact_id = ?')
    .get(contact) as { id: string; version: number };
  return { db, contact, method };
}

test('contactMethod.clearBounce needs a note, clears the flag and is audited', () => {
  const { db, contact, method } = bouncingContact();
  const clear = (actor: typeof BANKER, note: string, version = method.version) =>
    run(db, actor, 'contactMethod.clearBounce', { id: method.id, note }, version);
  assert.equal(
    statusOf(() => clear(ANALYST, 'Confirmed by phone')),
    403,
  );
  assert.equal(
    statusOf(() => clear(BANKER, '  ')),
    400,
  );
  assert.equal(
    statusOf(() => clear(BANKER, 'Confirmed by phone')),
    0,
  );
  const row = db.prepare('SELECT bounced_at FROM contact_methods WHERE id = ?').get(method.id);
  assert.equal(row?.bounced_at, null);
  const audit = db
    .prepare("SELECT after_json FROM audit_log WHERE command = 'contactMethod.clearBounce'")
    .get() as { after_json: string };
  assert.match(audit.after_json, /Confirmed by phone/);
  assert.equal(
    statusOf(() => clear(BANKER, 'Again', method.version + 1)),
    409,
  );
  const sequence = db.prepare('SELECT id FROM sequences LIMIT 1').get() as
    { id: string } | undefined;
  const plan = planEnrollment(db, sequence?.id ?? 'none', BANKER, [contact]);
  assert.notEqual(plan[0]?.skip, 'Email bounced');
});

test('the user.setTheme command saves per account, with a version', () => {
  const db = freshDatabase();
  run(db, BANKER, 'user.setTheme', { theme: 'dark' });
  run(db, BANKER, 'user.setTheme', { theme: 'light' });
  const row = db
    .prepare('SELECT theme, version FROM user_preferences WHERE user_id = ?')
    .get(BANKER.id);
  assert.deepEqual({ ...row }, { theme: 'light', version: 2 });
  const other = db
    .prepare('SELECT count(*) AS n FROM user_preferences WHERE user_id = ?')
    .get(OTHER_BANKER.id);
  assert.equal(other?.n, 0);
  assert.equal(
    statusOf(() => run(db, BANKER, 'user.setTheme', { theme: 'blue' })),
    400,
  );
});

test('the account theme wins over the cookie, and the first save adopts the choice', async () => {
  const db = freshDatabase();
  const server = createApp(db, 'local', { log: () => undefined });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const home = async (cookie: string) => {
      const text = await (await fetch(`${base}/`, { headers: { cookie } })).text();
      return text.match(/data-theme="(\w+)"/)?.[1];
    };
    assert.equal(await home('crm_theme=dark'), 'dark');
    const save = await fetch(`${base}/me/theme`, {
      method: 'POST',
      redirect: 'manual',
      headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: LOCAL_CSRF_TOKEN, theme: 'light' }),
    });
    assert.equal(save.status, 303);
    assert.equal(await home('crm_theme=dark'), 'light');
    assert.equal(await home(''), 'light');
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

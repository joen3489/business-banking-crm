import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAIL_ACTOR } from '../src/commands/mail.ts';
import { connectMailbox, deltaPage } from './fake-graph.ts';
import { ADMIN, BANKER, OTHER_BANKER, count, run, statusOf } from './helpers.ts';
import {
  addContact,
  get,
  kept,
  post,
  recent,
  sessionFor,
  start,
  stranger,
  sync,
} from './mail-unlogged-harness.ts';
import type { Env } from './mail-unlogged-harness.ts';

const INBOX = 'mailFolders/inbox';
const FRESH = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/fresh';

function skipTotal(env: Env): number {
  const row = env.db.prepare('SELECT coalesce(sum(count), 0) AS n FROM mail_skip_counts').get() as {
    n: number;
  };
  return row.n;
}

function cursorOf(env: Env): unknown {
  return env.db
    .prepare(
      "SELECT delta_link, next_link FROM mail_cursors WHERE connection_id = ? AND folder = 'inbox'",
    )
    .get(env.id);
}

function turnOnByForm(env: Env, actor = BANKER) {
  return post(env, sessionFor(env, actor), '/me/outlook/not-logged/setting', { enabled: 'on' });
}

test('turning the list on reads the inbox at once and keeps only what a sync would keep', async () => {
  const env = await start();
  try {
    await sync(env, []);
    run(env.db, BANKER, 'mailExclusion.add', { value: 'blocked.example' });
    addContact(env.db, 'Pat Owner', 'owner@acme.example');
    const from = (address: string) => ({ emailAddress: { address, name: 'Someone' } });
    const inbox = [
      stranger(),
      stranger({ subject: 'My account number is 4417 1234 5678 9010' }),
      stranger({ body: { contentType: 'text', content: 'Routing number 021000021 for the wire' } }),
      stranger({ categories: ['CRM private'] }),
      stranger({ from: from('anyone@blocked.example') }),
      stranger({ from: from('owner@acme.example') }),
      stranger({ receivedDateTime: recent(20) }),
    ];
    const cursor = cursorOf(env);
    const skips = skipTotal(env);
    env.graph.on(INBOX, () => deltaPage(inbox, { delta: FRESH }));
    const saved = await turnOnByForm(env);
    assert.equal(saved.headers.get('location'), '/me/outlook?notice=setting');
    const rows = kept(env.db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.from_address, 'lee@cpa-firm.example');
    assert.equal(rows[0]?.subject, 'Referral for a new client');
    // The read covers the connector's own window, and changes nothing a sync keeps.
    assert.match(env.graph.mailRequests.at(-1) ?? '', /receivedDateTime%20ge%20/);
    assert.deepEqual(cursorOf(env), cursor);
    assert.equal(skipTotal(env), skips);
    assert.equal(count(env.db, 'mail_messages'), 0);
    assert.equal(count(env.db, 'activities'), 0);
    const audit = JSON.stringify(
      env.db.prepare("SELECT * FROM audit_log WHERE command = 'mail.fillUnlogged'").all(),
    );
    assert.ok(audit.length > 2);
    assert.ok(!audit.includes('cpa-firm'));
    assert.ok(!audit.includes('Referral for a new client'));
    env.graph.on(INBOX, () => deltaPage(inbox, { delta: FRESH }));
    await turnOnByForm(env);
    assert.equal(count(env.db, 'mail_unlogged'), 1);
  } finally {
    env.server.close();
  }
});

test('another banker turning the list on fills only their own list, and only mail sync may fill', async () => {
  const env = await start();
  try {
    const other = connectMailbox(env.db, OTHER_BANKER, env.graph);
    env.graph.on(INBOX, () => deltaPage([stranger()], { delta: FRESH }));
    await turnOnByForm(env, OTHER_BANKER);
    const rows = kept(env.db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.connection_id, other.connectionId);
    const byId = `/me/outlook/not-logged?connection=${other.connectionId}`;
    assert.equal((await get(env, sessionFor(env, BANKER), byId)).status, 404);
    const input = { connectionId: other.connectionId, messages: [], staffDomains: [] };
    for (const actor of [BANKER, OTHER_BANKER, ADMIN]) {
      assert.equal(
        statusOf(() => run(env.db, actor, 'mail.fillUnlogged', input)),
        403,
      );
    }
    const listOff = { ...input, connectionId: env.id };
    assert.equal(
      statusOf(() => run(env.db, MAIL_ACTOR, 'mail.fillUnlogged', listOff)),
      409,
    );
  } finally {
    env.server.close();
  }
});

test('when Outlook cannot be read, the setting is still saved and the page says the list fills later', async () => {
  const env = await start();
  try {
    const saved = await turnOnByForm(env);
    assert.equal(saved.headers.get('location'), '/me/outlook?notice=setting-later');
    const page = await (
      await get(env, sessionFor(env, BANKER), '/me/outlook?notice=setting-later')
    ).text();
    assert.match(page, /the list fills as the next sync brings in mail/);
    assert.match(page, /Open your Not logged list/);
    assert.equal(count(env.db, 'mail_unlogged'), 0);
  } finally {
    env.server.close();
  }
});

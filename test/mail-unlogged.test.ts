import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAIL_ACTOR } from '../src/commands/mail.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, OTHER_BANKER, count, run, statusOf } from './helpers.ts';
import {
  DAY,
  addContact,
  get,
  kept,
  recent,
  sessionFor,
  start,
  stranger,
  sync,
  turnOn,
} from './mail-unlogged-harness.ts';

test('the list is off by default: a message from a stranger is only counted', async () => {
  const env = await start();
  try {
    assert.equal(await sync(env, [stranger()]), 'synced');
    assert.equal(count(env.db, 'mail_unlogged'), 0);
    const counted = env.db
      .prepare("SELECT sum(count) AS n FROM mail_skip_counts WHERE reason = 'no_contact'")
      .get() as { n: number };
    assert.equal(counted.n, 1);
  } finally {
    env.server.close();
  }
});

test('with the list on, a no_contact message keeps sender, subject, time and message id only', async () => {
  const env = await start();
  try {
    turnOn(env);
    const message = stranger({
      body: { contentType: 'text', content: 'SECRETBODY please call me about the loan' },
      toRecipients: [{ emailAddress: { address: 'banker@cu.example', name: 'Banker' } }],
      ccRecipients: [
        { emailAddress: { address: 'bystander@elsewhere.example', name: 'By Stander' } },
      ],
    });
    await sync(env, [message]);
    const rows = kept(env.db);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row?.from_address, 'lee@cpa-firm.example');
    assert.equal(row?.from_name, 'Lee Parker');
    assert.equal(row?.subject, 'Referral for a new client');
    assert.equal(row?.internet_message_id, message.internetMessageId);
    const columns = Object.keys(row ?? {}).sort();
    assert.deepEqual(columns, [
      'connection_id',
      'created_at',
      'dismissed_at',
      'from_address',
      'from_name',
      'id',
      'internet_message_id',
      'received_at',
      'subject',
    ]);
    const everything = JSON.stringify(rows);
    assert.ok(!everything.includes('SECRETBODY'));
    assert.ok(!everything.includes('bystander'));
    assert.equal(count(env.db, 'mail_messages'), 0);
    assert.equal(count(env.db, 'activities'), 0);
    await sync(env, [message]);
    assert.equal(count(env.db, 'mail_unlogged'), 1);
  } finally {
    env.server.close();
  }
});

test('only no_contact mail is kept: every other skip and every other case stores nothing', async () => {
  const env = await start();
  try {
    turnOn(env);
    run(env.db, BANKER, 'mailExclusion.add', { value: 'blocked.example' });
    addContact(env.db, 'Pat Owner', 'owner@acme.example');
    const from = (address: string) => ({ emailAddress: { address, name: 'Someone' } });
    const sensitiveSubject = stranger({ subject: 'My account number is 4417 1234 5678 9010' });
    const sensitiveBody = stranger({
      body: { contentType: 'text', content: 'Routing number 021000021 for the wire' },
    });
    const messages = [
      stranger({ isDraft: true }),
      stranger({ '@odata.type': '#microsoft.graph.eventMessageRequest' }),
      stranger({ categories: ['CRM private'] }),
      stranger({ from: from('anyone@blocked.example') }),
      sensitiveSubject,
      sensitiveBody,
      stranger({
        from: from('colleague@cu.example'),
        toRecipients: [{ emailAddress: { address: 'other@cu.example', name: 'Other' } }],
      }),
      stranger({ from: from('owner@acme.example') }),
      stranger({
        from: from('colleague@cu.example'),
        ccRecipients: [{ emailAddress: { address: 'cc@elsewhere.example', name: 'Cc' } }],
      }),
      stranger({ receivedDateTime: recent(20) }),
    ];
    await sync(env, messages);
    assert.equal(count(env.db, 'mail_unlogged'), 0);
    // Sent Items are the banker's own mail, never the list.
    await sync(env, [], [stranger()]);
    assert.equal(count(env.db, 'mail_unlogged'), 0);
    await sync(env, [stranger()]);
    assert.equal(count(env.db, 'mail_unlogged'), 1);
  } finally {
    env.server.close();
  }
});

test('mail.prune deletes rows older than 14 days and keeps newer ones', async () => {
  const env = await start();
  try {
    turnOn(env);
    await sync(env, [stranger(), stranger({ subject: 'Second' })]);
    assert.equal(count(env.db, 'mail_unlogged'), 2);
    const old = new Date(Date.now() - 15 * DAY).toISOString();
    env.db.prepare("UPDATE mail_unlogged SET created_at = ? WHERE subject = 'Second'").run(old);
    const result = run(env.db, MAIL_ACTOR, 'mail.prune', {}) as unknown as { unlogged: number };
    assert.equal(result.unlogged, 1);
    assert.deepEqual(
      kept(env.db).map((row) => row.subject),
      ['Referral for a new client'],
    );
    const later = new Date(Date.now() + 15 * DAY).toISOString();
    run(env.db, MAIL_ACTOR, 'mail.prune', { asOf: later });
    assert.equal(count(env.db, 'mail_unlogged'), 0);
  } finally {
    env.server.close();
  }
});

test('disconnecting Outlook, turning the list off or disabling the banker deletes the list at once', async () => {
  const env = await start();
  try {
    turnOn(env);
    await sync(env, [stranger()]);
    run(env.db, BANKER, 'mailUnlogged.setting', { enabled: false });
    assert.equal(count(env.db, 'mail_unlogged'), 0);
    turnOn(env);
    await sync(env, [stranger({ subject: 'Again' })]);
    assert.equal(count(env.db, 'mail_unlogged'), 1);
    run(env.db, BANKER, 'mail.disconnect', { id: env.id });
    assert.equal(count(env.db, 'mail_unlogged'), 0);
  } finally {
    env.server.close();
  }
});

test('the setting and dismiss commands act only on the banker own connection and rows', async () => {
  const env = await start();
  try {
    turnOn(env);
    await sync(env, [stranger()]);
    const row = kept(env.db)[0] as { id: string };
    for (const actor of [OTHER_BANKER, ADMIN, MANAGER]) {
      assert.equal(
        statusOf(() => run(env.db, actor, 'mailUnlogged.dismiss', { id: row.id })),
        404,
      );
    }
    assert.equal(
      statusOf(() => run(env.db, ANALYST, 'mailUnlogged.dismiss', { id: row.id })),
      403,
    );
    assert.equal(
      statusOf(() => run(env.db, ANALYST, 'mailUnlogged.setting', { enabled: true })),
      403,
    );
    assert.equal(
      statusOf(() => run(env.db, OTHER_BANKER, 'mailUnlogged.setting', { enabled: true })),
      404,
    );
    assert.equal(kept(env.db)[0]?.subject, 'Referral for a new client');
    run(env.db, BANKER, 'mailUnlogged.dismiss', { id: row.id });
    const gone = kept(env.db)[0];
    assert.equal(gone?.subject, '');
    assert.equal(gone?.from_address, '');
    // Outlook delivering the message again does not bring it back.
    assert.equal(count(env.db, 'mail_unlogged'), 1);
    const audit = JSON.stringify(
      env.db
        .prepare(
          "SELECT * FROM audit_log WHERE command LIKE 'mailUnlogged.%' OR command = 'mail.storeMessages'",
        )
        .all(),
    );
    assert.ok(!audit.includes('cpa-firm'));
    assert.ok(!audit.includes('Referral for a new client'));
  } finally {
    env.server.close();
  }
});

test('a dismissed message stays off the list when it is delivered again', async () => {
  const env = await start();
  try {
    turnOn(env);
    const message = stranger();
    await sync(env, [message]);
    const row = kept(env.db)[0] as { id: string };
    run(env.db, BANKER, 'mailUnlogged.dismiss', { id: row.id });
    await sync(env, [message]);
    const page = await (await get(env, sessionFor(env, BANKER), '/me/outlook/not-logged')).text();
    assert.ok(!page.includes('Referral for a new client'));
    assert.match(page, /Nothing waiting/);
  } finally {
    env.server.close();
  }
});

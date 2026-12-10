import assert from 'node:assert/strict';
import { test } from 'node:test';
import { close, connect, get, post, signIn, start } from './files-harness.ts';
import type { Harness } from './files-harness.ts';

async function setup() {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const contact = harness.seed.contacts[8]?.[0] ?? '';
  const deal = harness.seed.deals[8] ?? '';
  return { harness, priya, contact, deal };
}

function emailOf(harness: Harness, contactId: string): string {
  const row = harness.db
    .prepare(
      "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
    )
    .get(contactId) as { v: string };
  return row.v;
}

const message = { subject: 'Following up', body: 'Hello,\n\nThanks for your time.' };

test('an unknown Cc offers "Add as contact and send", and the button adds the contact and sends', async () => {
  const { harness, priya, contact } = await setup();
  const path = `/contacts/${contact}/email`;
  const form = { _form: path, _page: path, to: emailOf(harness, contact), ...message };
  const refused = await post(harness, priya, path, { ...form, cc: 'pat.lee@outsider.example' });
  assert.equal(refused.status, 400);
  const text = await refused.text();
  assert.match(text, /is not a contact/);
  assert.match(text, /Add as contact and send/);
  const before = harness.db.prepare('SELECT count(*) AS n FROM contacts').get()?.n;
  const sent = await post(harness, priya, path, {
    ...form,
    cc: 'pat.lee@outsider.example',
    addCcContacts: '1',
  });
  assert.equal(sent.status, 303);
  assert.equal(
    harness.db.prepare('SELECT count(*) AS n FROM contacts').get()?.n,
    Number(before) + 1,
  );
  const added = harness.db
    .prepare(
      `SELECT c.display_name, cc.company_id FROM contact_methods m JOIN contacts c ON c.id = m.contact_id
       LEFT JOIN company_contacts cc ON cc.contact_id = c.id
       WHERE m.value_normalized = 'pat.lee@outsider.example'`,
    )
    .get();
  assert.equal(added?.display_name, 'Pat Lee');
  assert.ok(added?.company_id);
  await close(harness);
});

test('adding a Cc contact still refuses sensitive text, bad addresses and strangers in To', async () => {
  const { harness, priya, contact } = await setup();
  const path = `/contacts/${contact}/email`;
  const to = emailOf(harness, contact);
  const count = () => harness.db.prepare('SELECT count(*) AS n FROM contacts').get()?.n;
  const before = count();
  const flagged = { addCcContacts: '1', cc: 'new.person@outsider.example' };
  const sensitive = await post(harness, priya, path, {
    to,
    subject: 'Docs',
    body: 'My routing number is 021000021',
    ...flagged,
  });
  assert.equal(sensitive.status, 400);
  const bad = await post(harness, priya, path, { to, ...message, addCcContacts: '1', cc: 'nope' });
  assert.equal(bad.status, 400);
  const stranger = await post(harness, priya, path, {
    to: 'stranger@example.test',
    ...message,
    ...flagged,
  });
  assert.equal(stranger.status, 400);
  assert.equal(count(), before);
  await close(harness);
});

test('a file in the record folder is shared with the people in To and its link is inserted', async () => {
  const { harness, priya, contact, deal } = await setup();
  const path = `/deals/${deal}/email`;
  const compose = await (await get(harness, priya, path)).text();
  assert.match(compose, /Share a file with the recipients/);
  const select = /name="shareFile"[\s\S]*?<\/select>/.exec(compose)?.[0] ?? '';
  const itemId = /<option value="([^"]+)"[^>]*>\s*(?!Choose)/.exec(select)?.[1] ?? '';
  assert.ok(itemId);
  const to = emailOf(harness, contact);
  const fields = { _share: '1', shareFile: itemId, to, subject: 'Docs', body: 'See attached' };
  const countLogged = () =>
    Number(
      harness.db
        .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'fileActivity.log'")
        .get()?.n,
    );
  const before = countLogged();
  const shared = await post(harness, priya, path, fields);
  assert.equal(shared.status, 303);
  const location = shared.headers.get('location') ?? '';
  assert.match(location, /_find=insert/);
  const reloaded = await (await get(harness, priya, location)).text();
  assert.match(reloaded, /https:\/\/[^\s"<]*demo\.test/);
  assert.ok(reloaded.includes('See attached'));
  assert.ok(countLogged() > before);
  const stranger = await post(harness, priya, path, { ...fields, to: 'stranger@example.test' });
  assert.equal(stranger.status, 400);
  const nofile = await post(harness, priya, path, { ...fields, shareFile: 'missing' });
  assert.ok([400, 404].includes(nofile.status));
  await close(harness);
});

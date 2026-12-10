import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outlookScopes, sendEnabled } from '../src/mail/consent.ts';
import { close, connect, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';
import type { Rule } from './files-harness.ts';

function emailOf(harness: Harness, contactId: string): string {
  const row = harness.db
    .prepare(
      "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
    )
    .get(contactId) as { v: string };
  return row.v;
}

function templateId(harness: Harness, name: string): string {
  const row = harness.db.prepare('SELECT id FROM email_templates WHERE name = ?').get(name) as {
    id: string;
  };
  return row.id;
}

function sentActivities(harness: Harness): number {
  const row = harness.db
    .prepare(
      `SELECT count(*) AS n FROM activities a JOIN mail_messages m ON m.id = a.mail_message_id
       WHERE m.internet_message_id LIKE '<demo-outgoing-%'`,
    )
    .get() as { n: number };
  return row.n;
}

function graphMailCalls(calls: string[]): string[] {
  return calls.filter((call) => /\/me\/messages/.test(call));
}

type Setup = { harness: Harness; priya: Browser; calls: string[]; contact: string; deal: string };

async function setup(extra: Rule = () => null): Promise<Setup> {
  const calls: string[] = [];
  const harness = await start((url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    return extra(url, init);
  });
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  calls.length = 0;
  return {
    harness,
    priya,
    calls,
    contact: harness.seed.contacts[8]?.[0] ?? '',
    deal: harness.seed.deals[8] ?? '',
  };
}

const message = { subject: 'Following up', body: 'Hello,\n\nThanks for your time.' };

test('compose opens from a contact, company, deal and prospect entry, and the contact page has the button', async () => {
  const { harness, priya, contact, deal } = await setup();
  const company = harness.seed.companies[8] ?? '';
  const page = await (await get(harness, priya, `/contacts/${contact}`)).text();
  assert.match(page, new RegExp(`href="/contacts/${contact}/email"`));
  const compose = await (await get(harness, priya, `/contacts/${contact}/email`)).text();
  assert.ok(compose.includes(emailOf(harness, contact)));
  for (const path of [`/companies/${company}/email`, `/deals/${deal}/email`]) {
    const response = await get(harness, priya, path);
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), /Apply template/);
  }
  const entry = harness.db
    .prepare('SELECT id, list_id FROM prospect_entries WHERE contact_id IS NOT NULL LIMIT 1')
    .get() as { id: string; list_id: string };
  const entryPage = await get(
    harness,
    priya,
    `/prospecting/${entry.list_id}/entries/${entry.id}/email`,
  );
  assert.equal(entryPage.status, 200);
  await close(harness);
});

test('the Email button and the compose page are absent without sending, and for analysts', async () => {
  assert.equal(sendEnabled({ mode: 'entra' }, {}), false);
  assert.equal(sendEnabled({ mode: 'entra' }, { CRM_MS_SEND: '1' }), true);
  assert.equal(sendEnabled({ mode: 'demo' }, {}), true);
  assert.doesNotMatch(outlookScopes({}), /Mail\.Send/);
  assert.match(
    outlookScopes({ CRM_MS_SEND: '1', CRM_MS_FILES: '1' }),
    /Files\.ReadWrite Mail\.Send/,
  );
  const { harness, contact } = await setup();
  const analyst = await signIn(harness, 'lena');
  const page = await (await get(harness, analyst, `/contacts/${contact}`)).text();
  assert.doesNotMatch(page, /\/email"/);
  assert.equal((await get(harness, analyst, `/contacts/${contact}/email`)).status, 403);
  await close(harness);
});

test('a connection without Mail.Send is asked to reconnect, and mail keeps running', async () => {
  const { harness, priya, contact } = await setup((url, init) =>
    url.includes('login.microsoftonline.com') && String(init?.body).includes('Mail.Send')
      ? Response.json({ error: 'invalid_grant' }, { status: 400 })
      : null,
  );
  const text = await (await get(harness, priya, `/contacts/${contact}/email`)).text();
  assert.match(text, /Reconnect Outlook to turn on sending/);
  assert.doesNotMatch(text, /Apply template/);
  const status = harness.db.prepare('SELECT status FROM mail_connections').get() as {
    status: string;
  };
  assert.equal(status.status, 'active');
  await close(harness);
});

test('applying a template merges fields, leaves unknown and missing ones visible and flags them', async () => {
  const { harness, priya, contact } = await setup();
  harness.db
    .prepare(
      "UPDATE email_templates SET subject = 'Hi {{contact.first_name}} {{nope}}' WHERE name = 'Document request'",
    )
    .run();
  const id = templateId(harness, 'Document request');
  const query = new URLSearchParams({
    _find: 'template',
    _form: `/contacts/${contact}/email`,
    _page: `/contacts/${contact}/email`,
    template: id,
    to: emailOf(harness, contact),
  });
  const text = await (await get(harness, priya, `/contacts/${contact}/email?${query}`)).text();
  const first = harness.db.prepare('SELECT first_name FROM contacts WHERE id = ?').get(contact) as {
    first_name: string;
  };
  assert.ok(text.includes(`Hi ${first.first_name} {{nope}}`));
  assert.match(text, /\{\{nope\}\} is not a merge field/);
  assert.doesNotMatch(text, /\{\{banker\.name\}\}/);
  assert.match(text, /Priya Nair/);
  await close(harness);
});

test('a contact email with no single open deal warns about the deal fields', async () => {
  const { harness, priya } = await setup();
  const contact = harness.seed.contacts[30]?.[0] ?? harness.seed.contacts[20]?.[0] ?? '';
  harness.db
    .prepare(
      "UPDATE deals SET status = 'lost', lost_reason = 'lost_to_competitor', closed_on = '2026-01-01'",
    )
    .run();
  const query = new URLSearchParams({
    _find: 'template',
    _form: `/contacts/${contact}/email`,
    _page: `/contacts/${contact}/email`,
    template: templateId(harness, 'Document request'),
    to: emailOf(harness, contact),
  });
  const text = await (await get(harness, priya, `/contacts/${contact}/email?${query}`)).text();
  assert.match(text, /\{\{deal\.name\}\} is blank/);
  await close(harness);
});

test('inserting a OneDrive link appends the file name and its address to the body', async () => {
  const { harness, priya, deal } = await setup();
  const page = await (await get(harness, priya, `/deals/${deal}/email`)).text();
  const option = /<option value="([^"]+)" >[^<]*Balance sheet[^<]*<\/option>/.exec(page);
  assert.ok(option, 'file option listed');
  const query = new URLSearchParams({
    _find: 'file',
    _form: `/deals/${deal}/email`,
    _page: `/deals/${deal}/email`,
    file: option[1] ?? '',
    body: 'See attached.',
  });
  const text = await (await get(harness, priya, `/deals/${deal}/email?${query}`)).text();
  assert.match(text, /See attached\.\n\nBalance sheet, last full year\.pdf: https:\/\//);
  await close(harness);
});

test('sending creates then sends through Graph, logs one activity, and the next sync adds no second', async () => {
  const { harness, priya, calls, contact, deal } = await setup();
  const to = emailOf(harness, contact);
  const response = await post(harness, priya, `/deals/${deal}/email`, { to, ...message });
  assert.equal(response.status, 303, await response.clone().text());
  const mail = graphMailCalls(calls);
  assert.match(mail[0] ?? '', /^POST .*\/me\/messages$/);
  assert.match(mail[1] ?? '', /^POST .*\/me\/messages\/[^/]+\/send$/);
  assert.equal(sentActivities(harness), 1);
  const links = harness.db
    .prepare(
      `SELECT count(*) AS n FROM activity_links l JOIN activities a ON a.id = l.activity_id
       WHERE a.subject = 'Following up' AND (l.deal_id = ? OR l.contact_id = ?)`,
    )
    .get(deal, contact) as { n: number };
  assert.equal(links.n, 2);
  const sync = await post(harness, priya, '/me/outlook/sync');
  assert.equal(sync.status, 303);
  assert.equal(sentActivities(harness), 1);
  const sighted = harness.db
    .prepare("SELECT count(*) AS n FROM mail_sightings WHERE graph_id LIKE 'demo-sent-%'")
    .get() as { n: number };
  assert.equal(sighted.n, 1);
  const again = await post(harness, priya, '/me/outlook/sync');
  assert.equal(again.status, 303);
  assert.equal(sentActivities(harness), 1);
  await close(harness);
});

test('the same form submitted twice sends once', async () => {
  const { harness, priya, calls, contact } = await setup();
  const fields = {
    to: emailOf(harness, contact),
    idempotencyKey: crypto.randomUUID(),
    ...message,
  };
  await post(harness, priya, `/contacts/${contact}/email`, fields);
  await post(harness, priya, `/contacts/${contact}/email`, fields);
  assert.equal(graphMailCalls(calls).filter((call) => call.endsWith('/send')).length, 1);
  assert.equal(sentActivities(harness), 1);
  await close(harness);
});

test('only contacts are written to; staff may be copied; strangers are refused before Graph', async () => {
  const { harness, priya, calls, contact } = await setup();
  const path = `/contacts/${contact}/email`;
  const stranger = await post(harness, priya, path, { to: 'stranger@example.test', ...message });
  assert.equal(stranger.status, 400);
  assert.match(await stranger.text(), /sends only to contacts/);
  const cc = await post(harness, priya, path, {
    to: emailOf(harness, contact),
    cc: 'outsider@example.test',
    ...message,
  });
  assert.equal(cc.status, 400);
  assert.equal(graphMailCalls(calls).length, 0);
  const staff = (
    harness.db.prepare("SELECT email FROM users WHERE role = 'manager'").get() as { email: string }
  ).email;
  const ok = await post(harness, priya, path, {
    to: emailOf(harness, contact),
    cc: staff,
    ...message,
  });
  assert.equal(ok.status, 303);
  assert.equal(sentActivities(harness), 1);
  await close(harness);
});

test('account, routing and Social Security numbers are refused before any Graph call', async () => {
  const { harness, priya, calls, contact } = await setup();
  const path = `/contacts/${contact}/email`;
  const to = emailOf(harness, contact);
  for (const body of ['My routing number is 021000021', 'SSN 123-45-6789 for the file']) {
    const response = await post(harness, priya, path, { to, subject: 'Docs', body });
    assert.equal(response.status, 400);
    assert.match(
      await response.text(),
      /Remove account, routing or Social Security numbers before sending/,
    );
  }
  const subject = await post(harness, priya, path, {
    to,
    subject: 'Account number 12345678901',
    body: 'Hello',
  });
  assert.equal(subject.status, 400);
  assert.equal(calls.filter((call) => call.includes('graph.microsoft.com')).length, 0);
  assert.equal(sentActivities(harness), 0);
  await close(harness);
});

test('a merge field left in the text blocks sending', async () => {
  const { harness, priya, calls, contact } = await setup();
  const response = await post(harness, priya, `/contacts/${contact}/email`, {
    to: emailOf(harness, contact),
    subject: 'Hello {{contact.first_name}}',
    body: 'Body',
  });
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Fill in or remove/);
  assert.equal(graphMailCalls(calls).length, 0);
  await close(harness);
});

test('a Graph failure shows a plain message, logs nothing and removes the draft', async () => {
  const { harness, priya, calls, contact } = await setup((url, init) =>
    init?.method === 'POST' && url.endsWith('/send')
      ? new Response('{"error":{"message":"secret detail"}}', { status: 500 })
      : null,
  );
  const response = await post(harness, priya, `/contacts/${contact}/email`, {
    to: emailOf(harness, contact),
    ...message,
  });
  const text = await response.text();
  assert.equal(response.status, 400);
  assert.match(text, /Outlook could not send this message/);
  assert.doesNotMatch(text, /secret detail/);
  assert.ok(calls.some((call) => call.startsWith('DELETE')));
  assert.equal(sentActivities(harness), 0);
  await close(harness);
});

test('the message body is sent as escaped HTML paragraphs', async () => {
  let sent = '';
  const { harness, priya, contact } = await setup((url, init) => {
    if (init?.method === 'POST' && url.endsWith('/me/messages')) {
      sent = String(init.body);
    }
    return null;
  });
  await post(harness, priya, `/contacts/${contact}/email`, {
    to: emailOf(harness, contact),
    subject: 'Hi',
    body: 'One <b>line</b>\nsecond line\n\nNew paragraph',
  });
  const content = (JSON.parse(sent) as { body: { content: string } }).body.content;
  assert.equal(content, '<p>One &lt;b&gt;line&lt;/b&gt;<br />second line</p><p>New paragraph</p>');
  await close(harness);
});

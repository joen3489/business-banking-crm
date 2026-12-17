import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { dealFolderName } from '../src/microsoft/files-write.ts';
import { outlookPage } from '../src/http/pages/mail.ts';
import { sourceLabel } from '../src/http/pages/timeline-source.ts';
import { BANKER, freshDatabase } from './helpers.ts';
import { close, connect, get, post, signIn, start } from './files-harness.ts';

const linkedDeal = (seed: { deals: string[] }) => seed.deals[8] ?? '';

test('a deal folder name drops the company when the deal name already starts with it', () => {
  assert.equal(
    dealFolderName('Cobalt Ridge Machining', 'Cobalt Ridge Machining Equipment'),
    'Cobalt Ridge Machining - Equipment',
  );
  assert.equal(
    dealFolderName('Cobalt Ridge Machining', 'Equipment line'),
    'Cobalt Ridge Machining - Equipment line',
  );
  assert.equal(dealFolderName('Acme', 'acme'), 'Acme');
});

test('the Files panel shows the folder name once and offers Download and Open in browser', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const base = `/deals/${linkedDeal(harness.seed)}`;
  const top = await (await get(harness, priya, base)).text();
  const folder = /href="(\/deals\/[^"]+\?folder=[^"#]+)#files">Financials/.exec(top)?.[1] ?? '';
  const page = await (await get(harness, priya, folder.replaceAll('&amp;', '&'))).text();
  const name = /Add a file to ([^<]+)</.exec(page)?.[1] ?? '';
  assert.ok(name);
  const root = await (await get(harness, priya, base)).text();
  assert.equal(
    root.split('<strong>Cobalt Ridge Machining - Equipment loan</strong>').length - 1,
    1,
  );
  assert.doesNotMatch(root, /Cobalt Ridge Machining - Cobalt Ridge/);
  assert.match(page, new RegExp(`href="${base}/files/download\\?item=[^"]+"\\s*>Download`));
  assert.match(page, /Open in browser/);
  await close(harness);
});

test('Download fetches a fresh address with the viewer token on every click and never caches it', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const base = `/deals/${linkedDeal(harness.seed)}`;
  const top = await (await get(harness, priya, base)).text();
  const folder = /href="(\/deals\/[^"]+\?folder=[^"#]+)#files">Financials/.exec(top)?.[1] ?? '';
  const page = await (await get(harness, priya, folder.replaceAll('&amp;', '&'))).text();
  const link = /href="([^"]+files\/download\?item=[^"]+)"/.exec(page)?.[1] ?? '';
  assert.ok(link);
  const before = harness.drive.length;
  const first = await get(harness, priya, link.replaceAll('&amp;', '&'));
  assert.equal(first.status, 302);
  assert.match(first.headers.get('location') ?? '', /^https:\/\/download\.demo\.test\//);
  assert.match(first.headers.get('cache-control') ?? '', /no-store/);
  await get(harness, priya, link.replaceAll('&amp;', '&'));
  const calls = harness.drive.slice(before).filter((call) => call.url.includes('downloadUrl'));
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.token.length > 0));
  assert.equal(new Set(harness.drive.map((call) => call.token)).size, 1);
  const stored = harness.db.prepare('SELECT * FROM record_folders').all();
  assert.ok(!JSON.stringify(stored).includes('download.demo.test'));
  await close(harness);
});

test('Download refuses a folder, an unknown item and a viewer with no connection', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const path = `/deals/${linkedDeal(harness.seed)}/files/download`;
  assert.equal((await get(harness, priya, `${path}?item=item-1`)).status, 400);
  assert.equal((await get(harness, priya, `${path}?item=nope`)).status, 400);
  assert.equal((await get(harness, priya, path)).status, 404);
  const tom = await signIn(harness, 'tom');
  assert.equal((await get(harness, tom, `${path}?item=item-1`)).status, 400);
  await close(harness);
});

test('the Outlook page says who turns on files, calendar and sending only when files are off', () => {
  const db = freshDatabase();
  const line = /Files, calendar and sending are turned on by your administrator\./;
  assert.match(outlookPage(db, BANKER, true, undefined, false, false).toString(), line);
  assert.doesNotMatch(outlookPage(db, BANKER, true, undefined, false, true).toString(), line);
});

test('timeline labels say where an activity came from', () => {
  const email = { kind: 'email', origin: 'outlook', crm_sent: 0 };
  assert.equal(sourceLabel(email), 'Logged from Outlook');
  assert.equal(sourceLabel({ ...email, crm_sent: 1 }), 'Sent from the CRM');
  assert.equal(sourceLabel({ ...email, kind: 'meeting' }), 'From Outlook calendar');
  assert.equal(sourceLabel({ ...email, origin: 'manual' }), null);
});

test('mail sent from the CRM reads "Sent from the CRM" on the contact timeline', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const contact = harness.seed.contacts[8]?.[0] ?? '';
  const row = harness.db
    .prepare(
      "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
    )
    .get(contact) as { v: string };
  const sent = await post(harness, priya, `/contacts/${contact}/email`, {
    to: row.v,
    subject: 'Polish pass hello',
    body: 'Thanks for your time.',
  });
  assert.equal(sent.status, 303);
  const page = await (await get(harness, priya, `/contacts/${contact}`)).text();
  assert.match(page, /Polish pass hello/);
  assert.match(page, /Sent from the CRM/);
  await close(harness);
});

test('prospect rows put status and Save on one line, fold Edit, and keep Remove small with a confirm', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const index = await (await get(harness, priya, '/prospecting')).text();
  const href = /href="(\/prospecting\/[^"]+)"/.exec(index)?.[1] ?? '';
  const page = await (await get(harness, priya, href)).text();
  assert.match(
    page,
    /<form class="inline-form"[^>]*>[\s\S]*?<select[\s\S]*?<button[^>]*class="primary small"/,
  );
  assert.match(page, /<summary>Edit<\/summary>/);
  assert.doesNotMatch(page, /Follow-up and note/);
  assert.match(page, /<details class="confirm">\s*<summary class="button danger small">Remove/);
  assert.match(page, /class="prospect-name"/);
  const css = readFileSync(new URL('../src/http/static/directory.css', import.meta.url), 'utf8');
  assert.match(css, /\.prospect-name \.record-identity \{[^}]*overflow-wrap: normal/);
  await close(harness);
});

test('Today task rows keep Done first and group a hidden-labelled snooze select with its button', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const page = await (await get(harness, priya, '/')).text();
  const row = /<li[^>]*>\s*<div class="task-done">[\s\S]*?<\/li>/.exec(page)?.[0] ?? '';
  assert.ok(row);
  assert.ok(row.indexOf('>Done<') < row.indexOf('>Snooze<'));
  assert.match(
    row,
    /<div class="snooze-group">\s*<label class="visually-hidden"[^>]*>Snooze until<\/label>/,
  );
  assert.match(row, /<button type="submit" class="small">Snooze<\/button>/);
  assert.doesNotMatch(page, /<label>\s*Snooze until/);
  await close(harness);
});

test('the sidebar entrance slides but never fades', () => {
  const css = readFileSync(new URL('../src/http/static/shell.css', import.meta.url), 'utf8');
  const frames = /@keyframes nav-enter \{[\s\S]*?\n {2}\}/.exec(css)?.[0] ?? '';
  assert.match(frames, /translateY/);
  assert.doesNotMatch(frames, /opacity/);
});

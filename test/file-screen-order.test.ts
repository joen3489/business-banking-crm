import assert from 'node:assert/strict';
import { test } from 'node:test';
import { close, connect, get, post, signIn, start, upload } from './files-harness.ts';
import type { Harness } from './files-harness.ts';

const SENSITIVE_NAME = 'Acct 4471 statement.pdf';
const FILE_NAME = /"name":"[^"]*\.(?:txt|pdf|xlsx|docx)"/g;

/** A harness whose OneDrive reports every file under a sensitive name once `renaming.on` is set. */
function renamingHarness() {
  const renaming = { on: false };
  const rewrite = (text: string) =>
    renaming.on ? text.replace(FILE_NAME, `"name":"${SENSITIVE_NAME}"`) : text;
  return { renaming, harnessPromise: start(() => null, rewrite) };
}

function contactEmail(harness: Harness, contactId: string): string {
  const row = harness.db
    .prepare(
      "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
    )
    .get(contactId) as { v: string };
  return row.v;
}

const loggedFileEvents = (harness: Harness) =>
  Number(
    harness.db
      .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'fileActivity.log'")
      .get()?.n,
  );
const linkCalls = (harness: Harness) =>
  harness.drive.filter((call) => call.url.includes('/createLink')).length;
const writeCalls = (harness: Harness) =>
  harness.drive.filter((call) => /createUploadSession|\/content/.test(call.url)).length;

test('a sensitive file name is refused before the compose share makes a OneDrive link', async () => {
  const { renaming, harnessPromise } = renamingHarness();
  const harness = await harnessPromise;
  try {
    const priya = await signIn(harness, 'priya');
    await connect(harness, priya);
    const contact = harness.seed.contacts[8]?.[0] ?? '';
    const deal = harness.seed.deals[8] ?? '';
    const path = `/deals/${deal}/email`;
    const compose = await (await get(harness, priya, path)).text();
    const select = /name="shareFile"[\s\S]*?<\/select>/.exec(compose)?.[0] ?? '';
    const itemId = /<option value="([^"]+)"[^>]*>\s*(?!Choose)/.exec(select)?.[1] ?? '';
    assert.ok(itemId);
    renaming.on = true;
    const events = loggedFileEvents(harness);
    const refused = await post(harness, priya, path, {
      _share: '1',
      shareFile: itemId,
      to: contactEmail(harness, contact),
      subject: 'Docs',
      body: 'See attached',
    });
    assert.equal(refused.status, 400);
    assert.match(await refused.text(), /looks like an account or routing number/);
    assert.equal(linkCalls(harness), 0);
    assert.equal(loggedFileEvents(harness), events);
  } finally {
    await close(harness);
  }
});

test('a sensitive file name is refused before the share page makes a OneDrive link', async () => {
  const { renaming, harnessPromise } = renamingHarness();
  const harness = await harnessPromise;
  try {
    const priya = await signIn(harness, 'priya');
    await connect(harness, priya);
    const company = harness.seed.companies[1] ?? '';
    await post(harness, priya, `/companies/${company}/files/create`);
    await upload(harness, priya, `/companies/${company}/files/upload`, {
      name: 'Notes.txt',
      bytes: new Uint8Array(40),
    });
    const panel = await (await get(harness, priya, `/companies/${company}`)).text();
    const item = /files\/share\?item=([^"]+)"/.exec(panel)?.[1] ?? '';
    assert.ok(item);
    renaming.on = true;
    const events = loggedFileEvents(harness);
    const refused = await post(harness, priya, `/companies/${company}/files/share`, { item });
    assert.equal(refused.status, 400);
    assert.equal(linkCalls(harness), 0);
    assert.equal(loggedFileEvents(harness), events);
  } finally {
    await close(harness);
  }
});

test('a sensitive file name is refused before anything is uploaded', async () => {
  const harness = await start();
  try {
    const priya = await signIn(harness, 'priya');
    await connect(harness, priya);
    const company = harness.seed.companies[1] ?? '';
    const path = `/companies/${company}/files/upload`;
    await post(harness, priya, `/companies/${company}/files/create`);
    const writes = writeCalls(harness);
    const events = loggedFileEvents(harness);
    // Four digits next to "Checking" read as the end of an account number; the rule stays strict.
    for (const name of [SENSITIVE_NAME, 'Checking 2291 Nov.pdf']) {
      const refused = await upload(harness, priya, path, { name, bytes: new Uint8Array(40) });
      assert.match(refused.headers.get('location') ?? '', /files=sensitive-name/);
    }
    assert.equal(writeCalls(harness), writes);
    assert.equal(loggedFileEvents(harness), events);
    const fine = await upload(harness, priya, path, {
      name: '2025 tax return.pdf',
      bytes: new Uint8Array(40),
    });
    assert.match(fine.headers.get('location') ?? '', /files=uploaded/);
    assert.ok(loggedFileEvents(harness) > events);
  } finally {
    await close(harness);
  }
});

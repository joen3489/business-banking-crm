import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outlookScopes, filesEnabled } from '../src/mail/consent.ts';
import { ANALYST, BANKER, count, freshDatabase, run, statusOf } from './helpers.ts';
import { close, connect, get, post, signIn, start, upload } from './files-harness.ts';

const linkedDeal = (seed: { deals: string[] }) => seed.deals[8] ?? '';
const freshDeal = (seed: { deals: string[] }) => seed.deals[0] ?? '';

test('the linked deal shows its folder, files, and a checklist from the live listing', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const before = await (await get(harness, priya, `/deals/${linkedDeal(harness.seed)}`)).text();
  assert.match(before, /Connect Outlook to see files/);
  assert.match(before, /Open in OneDrive/);
  assert.match(before, /rel="noopener noreferrer"/);
  await connect(harness, priya);
  const text = await (await get(harness, priya, `/deals/${linkedDeal(harness.seed)}`)).text();
  assert.match(text, /file-checklist/);
  assert.match(text, /Done<\/span> Financials/);
  assert.match(text, /Missing<\/span> Collateral/);
  const folder = /href="(\/deals\/[^"]+\?folder=[^"#]+)#files">Financials/.exec(text)?.[1];
  assert.ok(folder);
  const inside = await (await get(harness, priya, folder.replaceAll('&amp;', '&'))).text();
  assert.match(inside, /Balance sheet, last full year\.pdf/);
  assert.match(inside, /Profit and loss, last full year\.xlsx/);
  assert.match(inside, /<strong>Financials<\/strong>/);
  assert.match(inside, /Add a file to Financials/);
  await close(harness);
});

test('a folder outside the linked one is never listed', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const outside = harness.drive.length;
  const text = await (
    await get(harness, priya, `/deals/${linkedDeal(harness.seed)}?folder=item-1`)
  ).text();
  assert.ok(harness.drive.length > outside);
  assert.match(text, /Tax returns/);
  assert.doesNotMatch(text, /<strong>CRM Deals<\/strong>/);
  const sent = await upload(
    harness,
    priya,
    `/deals/${linkedDeal(harness.seed)}/files/upload?folder=item-1`,
    { name: 'x.txt', bytes: new Uint8Array(4) },
  );
  assert.match(sent.headers.get('location') ?? '', /files=no-access/);
  await close(harness);
});

test('create makes the folder and its subfolders in the banker own drive; unlink forgets it', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const deal = freshDeal(harness.seed);
  const created = await post(harness, priya, `/deals/${deal}/files/create`);
  assert.equal(created.status, 303);
  const row = harness.db.prepare('SELECT * FROM record_folders WHERE record_id = ?').get(deal) as {
    name: string;
    owner_user_id: string;
    id: string;
    version: number;
  };
  assert.match(row.name, / - /);
  const text = await (await get(harness, priya, `/deals/${deal}`)).text();
  for (const label of ['Financials', 'Tax returns', 'Legal', 'Collateral', 'Correspondence']) {
    assert.match(text, new RegExp(`Missing</span> ${label}`));
  }
  const audit = harness.db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'record_folder'")
    .get() as { n: number };
  assert.ok(audit.n >= 2);
  const again = await post(harness, priya, `/deals/${deal}/files/create`);
  assert.equal(again.status, 409);
  await post(harness, priya, `/deals/${deal}/files/unlink`, { expectedVersion: row.version });
  assert.equal(
    harness.db.prepare('SELECT 1 FROM record_folders WHERE record_id = ?').get(deal),
    undefined,
  );
  await close(harness);
});

test('find and link an existing folder', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const company = harness.seed.companies[3] ?? '';
  const found = await (
    await get(harness, priya, `/companies/${company}?findFolder=Financials`)
  ).text();
  const itemId = /name="itemId" value="([^"]+)"/.exec(found)?.[1] ?? '';
  const driveId = /name="driveId" value="([^"]+)"/.exec(found)?.[1] ?? '';
  assert.ok(itemId);
  const linked = await post(harness, priya, `/companies/${company}/files/link`, {
    driveId,
    itemId,
  });
  assert.equal(linked.status, 303);
  const page = await (await get(harness, priya, `/companies/${company}`)).text();
  assert.match(page, /<strong>Financials<\/strong>/);
  assert.doesNotMatch(page, /file-checklist/);
  await close(harness);
});

test('small and chunked uploads land in the folder', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const path = `/deals/${linkedDeal(harness.seed)}`;
  const small = await upload(harness, priya, `${path}/files/upload`, {
    name: 'Rent roll.xlsx',
    bytes: new Uint8Array(1000),
  });
  assert.match(small.headers.get('location') ?? '', /files=uploaded/);
  const big = await upload(harness, priya, `${path}/files/upload`, {
    name: 'Appraisal.pdf',
    bytes: new Uint8Array(6 * 1024 * 1024),
  });
  assert.match(big.headers.get('location') ?? '', /files=uploaded/);
  const page = await (await get(harness, priya, `${path}`)).text();
  assert.match(page, /Rent roll\.xlsx/);
  assert.match(page, /Appraisal\.pdf/);
  assert.match(page, /6\.0 MB/);
  const bad = await upload(
    harness,
    priya,
    `${path}/files/upload`,
    {
      name: 'x.txt',
      bytes: new Uint8Array(3),
    },
    'wrong',
  );
  assert.equal(bad.status, 403);
  await close(harness);
});

test('a refusal from OneDrive reads "No access in OneDrive" without ids', async () => {
  const harness = await start((url) =>
    url.includes('/drives/')
      ? Response.json(
          { error: { code: 'accessDenied', message: 'secret-id-123' } },
          { status: 403 },
        )
      : null,
  );
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const text = await (await get(harness, priya, `/deals/${linkedDeal(harness.seed)}`)).text();
  assert.match(text, /No access in OneDrive/);
  assert.doesNotMatch(text, /secret-id-123/);
  assert.doesNotMatch(text, /file-checklist/);
  await close(harness);
});

test('every listing uses the viewer own token, so another banker gets no access', async () => {
  const harness = await start();
  const tom = await signIn(harness, 'tom');
  await connect(harness, tom);
  const text = await (await get(harness, tom, `/deals/${linkedDeal(harness.seed)}`)).text();
  assert.match(text, /No access in OneDrive/);
  assert.doesNotMatch(text, /Profit and loss/);
  assert.ok(harness.drive.length > 0);
  for (const call of harness.drive) {
    assert.equal(call.token, `demo-access:${tom.email}`);
  }
  await close(harness);
});

test('a viewer without a connection is told to connect; a connection without the permission to reconnect', async () => {
  const harness = await start((url, init) =>
    url.includes('login.microsoftonline.com') && String(init?.body).includes('Files.ReadWrite')
      ? Response.json({ error: 'consent_required' }, { status: 400 })
      : null,
  );
  const lena = await signIn(harness, 'lena');
  const none = await (await get(harness, lena, `/deals/${linkedDeal(harness.seed)}`)).text();
  assert.match(none, /Connect Outlook to see files/);
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const text = await (await get(harness, priya, `/deals/${linkedDeal(harness.seed)}`)).text();
  assert.match(text, /Reconnect Outlook to turn on files/);
  assert.match(text, /href="\/me\/outlook"/);
  const status = harness.db
    .prepare("SELECT status FROM mail_connections WHERE status = 'active'")
    .all();
  assert.ok(status.length >= 1);
  await close(harness);
});

test('analysts read the panel but cannot link, create, unlink or upload', async () => {
  const harness = await start();
  const lena = await signIn(harness, 'lena');
  const deal = freshDeal(harness.seed);
  const page = await (await get(harness, lena, `/deals/${deal}`)).text();
  assert.match(page, /No folder is linked yet/);
  assert.doesNotMatch(page, /Create deal folder/);
  for (const verb of ['link', 'create', 'unlink']) {
    assert.equal((await post(harness, lena, `/deals/${deal}/files/${verb}`)).status, 403);
  }
  const sent = await upload(harness, lena, `/deals/${linkedDeal(harness.seed)}/files/upload`, {
    name: 'x.txt',
    bytes: new Uint8Array(3),
  });
  assert.equal(sent.status, 403);
  await close(harness);
});

test('record folder commands: link, duplicate, unlink, roles', () => {
  const db = freshDatabase();
  const company = run(db, BANKER, 'company.create', { legalName: 'Maple Works' });
  const input = {
    object: 'company',
    recordId: company.id,
    driveId: 'd1',
    itemId: 'i1',
    name: 'Maple Works',
    webUrl: 'https://example.sharepoint.com/maple',
  };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'recordFolder.link', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'recordFolder.link', { ...input, webUrl: 'http://x' })),
    400,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'recordFolder.link', { ...input, recordId: 'nope' })),
    404,
  );
  const linked = run(db, BANKER, 'recordFolder.link', input);
  assert.equal(linked.version, 1);
  assert.equal(
    statusOf(() => run(db, BANKER, 'recordFolder.create', input)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'recordFolder.unlink', { id: linked.id }, 1)),
    403,
  );
  run(db, BANKER, 'recordFolder.unlink', { id: linked.id }, 1);
  assert.equal(count(db, 'record_folders'), 0);
  const made = run(db, BANKER, 'recordFolder.create', { ...input, subfolders: ['Legal'] });
  assert.ok(made.id);
});

test('files scopes are added only when the flag is on', () => {
  const base = outlookScopes({});
  assert.equal(base, 'openid profile offline_access User.Read Mail.Read');
  assert.equal(outlookScopes({ CRM_MS_FILES: '0' }), base);
  assert.equal(outlookScopes({ CRM_MS_FILES: '1' }), `${base} Files.ReadWrite`);
  assert.equal(filesEnabled({ mode: 'entra' }, {}), false);
  assert.equal(filesEnabled({ mode: 'entra' }, { CRM_MS_FILES: '1' }), true);
  assert.equal(filesEnabled({ mode: 'demo' }, {}), true);
});

test('without Outlook and without a folder, Files is one line with the way to connect', async () => {
  const harness = await start();
  try {
    const priya = await signIn(harness, 'priya');
    const text = await (await get(harness, priya, `/deals/${freshDeal(harness.seed)}`)).text();
    assert.match(
      text,
      /<summary>Files <span class="fold-note">Connect Outlook to see files<\/span><\/summary>/,
    );
    assert.match(text, /<div id="files">\s*<section class="card empty-row">/);
    assert.match(text, /href="\/me\/outlook"/);
    assert.match(text, /href="\/library">Team Library/);
  } finally {
    await close(harness);
  }
});

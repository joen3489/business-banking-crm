import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { ADMIN, ANALYST, BANKER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import { close, connect, emailOf, get, post, signIn, start, upload } from './files-harness.ts';
import type { Browser, Harness, Rule } from './files-harness.ts';

const linkedDeal = (seed: { deals: string[] }) => seed.deals[8] ?? '';
const LIBRARY_DRIVE = 'demo-drive-team-library';

function actorOf(harness: Harness, email: string): Actor {
  const row = harness.db
    .prepare('SELECT id, display_name, role FROM users WHERE email = ?')
    .get(email) as { id: string; display_name: string; role: Actor['role'] };
  return { id: row.id, name: row.display_name, role: row.role };
}

const text = async (response: Response) => response.text();

/** The share address of the first file in a deal's Financials folder. */
async function financialsFile(harness: Harness, browser: Browser): Promise<string> {
  const path = `/deals/${linkedDeal(harness.seed)}`;
  const top = await text(await get(harness, browser, path));
  const folder = /href="(\/deals\/[^"]+\?folder=[^"#]+)#files">Financials/.exec(top)?.[1] ?? '';
  const inside = await text(await get(harness, browser, folder.replaceAll('&amp;', '&')));
  const item = /files\/share\?item=([^"]+)"/.exec(inside)?.[1] ?? '';
  assert.ok(item);
  return `${path}/files/share?item=${item}`;
}

test('everyone browses the library with their own token; analysts cannot upload', async () => {
  const harness = await start();
  const lena = await signIn(harness, 'lena');
  const blocked = await text(await get(harness, lena, '/library'));
  assert.match(blocked, /Analysts cannot connect Outlook/);
  assert.doesNotMatch(blocked, /Add a file to/);
  const sent = await upload(harness, lena, '/library/upload', {
    name: 'x.txt',
    bytes: new Uint8Array(4),
  });
  assert.equal(sent.status, 403);
  const reader = await signIn(harness, 'tom');
  await connect(harness, reader);
  const page = await text(await get(harness, reader, '/library'));
  assert.match(page, /Marketing/);
  assert.match(page, /Collateral/);
  assert.match(page, /Welcome to the team library\.docx/);
  assert.match(page, /Add a file to/);
  const tokens = harness.drive.filter((call) => call.url.includes(LIBRARY_DRIVE));
  assert.ok(tokens.length > 0);
  assert.ok(tokens.every((call) => call.token.endsWith(reader.email)));
  const folder = /href="(\/library\?folder=[^"]+)">Marketing/.exec(page)?.[1] ?? '';
  const inside = await text(await get(harness, reader, folder));
  assert.match(inside, /Business banking one-pager\.pdf/);
  assert.match(inside, /sharepoint\.demo\.test/);
  const file = /library\/download\?item=([^"]+)"/.exec(inside)?.[1] ?? '';
  const download = await get(harness, reader, `/library/download?item=${file}`);
  assert.equal(download.status, 302);
  assert.match(download.headers.get('location') ?? '', /^https:\/\/download\.demo\.test\//);
  await close(harness);
});

test('a banker uploads into the library; a SharePoint 403 reads as plain words', async () => {
  let refuse = false;
  const rule: Rule = (url) =>
    refuse && url.includes(LIBRARY_DRIVE)
      ? Response.json({ error: { code: 'accessDenied' } }, { status: 403 })
      : null;
  const harness = await start(rule);
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const sent = await upload(harness, priya, '/library/upload', {
    name: 'Rate update.pdf',
    bytes: new Uint8Array(500),
  });
  assert.match(sent.headers.get('location') ?? '', /files=uploaded/);
  const page = await text(await get(harness, priya, '/library?files=uploaded'));
  assert.match(page, /File uploaded\./);
  assert.match(page, /Rate update\.pdf/);
  refuse = true;
  const denied = await get(harness, priya, '/library');
  assert.equal(denied.status, 200);
  assert.match(await text(denied), /You don&#39;t have access to this folder in SharePoint/);
  const refused = await upload(harness, priya, '/library/upload', {
    name: 'y.txt',
    bytes: new Uint8Array(4),
  });
  assert.match(refused.headers.get('location') ?? '', /files=no-access/);
  const download = await get(harness, priya, '/library/download?item=item-1');
  assert.match(download.headers.get('location') ?? '', /files=no-access/);
  await close(harness);
});

test('only admins set the library, which is resolved from a pasted address', async () => {
  const harness = await start();
  const dana = await signIn(harness, 'dana');
  const priya = await signIn(harness, 'priya');
  await connect(harness, dana);
  assert.equal((await get(harness, priya, '/admin/library')).status, 403);
  assert.equal((await post(harness, priya, '/admin/library', { address: 'x' })).status, 403);
  const bad = await post(harness, dana, '/admin/library', {
    address: 'https://elsewhere.example/sites/other',
  });
  assert.equal(bad.status, 400);
  const good = await post(harness, dana, '/admin/library', {
    address: 'https://sharepoint.demo.test/sites/business-banking/Documents',
    expectedVersion: '1',
  });
  assert.equal(good.status, 303);
  const row = harness.db.prepare('SELECT * FROM library_settings').get() as {
    name: string;
    site_id: string;
    version: number;
  };
  assert.equal(row.name, 'Business Banking Team Library');
  assert.equal(row.site_id, 'demo-site-business-banking');
  assert.equal(row.version, 2);
  const page = await text(await get(harness, dana, '/admin/library'));
  assert.match(page, /Business Banking Team Library/);
  await close(harness);
});

test('uploads on a deal log a timeline entry', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const path = `/deals/${linkedDeal(harness.seed)}`;
  await upload(harness, priya, `${path}/files/upload`, {
    name: 'Rent roll.xlsx',
    bytes: new Uint8Array(100),
  });
  const page = await text(await get(harness, priya, path));
  assert.match(page, /Uploaded Rent roll\.xlsx/);
  await close(harness);
});

test('a share link is organization scope and never anonymous, and is logged on the deal', async () => {
  const bodies: string[] = [];
  const rule: Rule = (url, init) => {
    if (url.includes('/createLink') || url.includes('/grant')) {
      bodies.push(`${url.split('/').pop()} ${String(init?.body)}`);
    }
    return null;
  };
  const previous = process.env.CRM_SHARE_SCOPE;
  process.env.CRM_SHARE_SCOPE = 'anonymous';
  const harness = await start(rule);
  try {
    const priya = await signIn(harness, 'priya');
    await connect(harness, priya);
    const form = await financialsFile(harness, priya);
    assert.match(await text(await get(harness, priya, form)), /never public/);
    const item = form.split('item=')[1] ?? '';
    const made = await post(harness, priya, form.split('?')[0] ?? '', { item });
    const page = await text(made);
    assert.equal(made.status, 200);
    assert.match(page, /https:\/\/sharepoint\.demo\.test\/share\//);
    assert.match(page, /insertUrl=/);
    assert.equal(bodies.length, 1);
    assert.doesNotMatch(bodies[0] ?? '', /anonymous/);
    assert.match(bodies[0] ?? '', /"scope":"organization"/);
    const deal = await text(await get(harness, priya, `/deals/${linkedDeal(harness.seed)}`));
    assert.match(deal, /Shared [^<]*last full year[^<]* with people in the credit union/);
  } finally {
    if (previous === undefined) {
      delete process.env.CRM_SHARE_SCOPE;
    } else {
      process.env.CRM_SHARE_SCOPE = previous;
    }
    await close(harness);
  }
});

test('a link for named people grants view access to them only', async () => {
  const bodies: string[] = [];
  const rule: Rule = (url, init) => {
    if (url.includes('/createLink') || url.includes('/grant')) {
      bodies.push(String(init?.body));
    }
    return null;
  };
  process.env.CRM_SHARE_SCOPE = 'users';
  const harness = await start(rule);
  try {
    const priya = await signIn(harness, 'priya');
    await connect(harness, priya);
    const form = (await financialsFile(harness, priya)).split('?');
    const item = form[1]?.split('=')[1] ?? '';
    const none = await post(harness, priya, form[0] ?? '', { item, people: '' });
    assert.equal(none.status, 400);
    const bad = await post(harness, priya, form[0] ?? '', { item, people: 'not an address' });
    assert.equal(bad.status, 400);
    const made = await post(harness, priya, form[0] ?? '', {
      item,
      people: 'owner@cobalt.example, cfo@cobalt.example',
    });
    assert.equal(made.status, 200);
    assert.match(bodies[0] ?? '', /"scope":"users"/);
    assert.match(bodies[1] ?? '', /owner@cobalt\.example/);
    assert.match(bodies[1] ?? '', /"roles":\["read"\]/);
    const deal = await text(await get(harness, priya, `/deals/${linkedDeal(harness.seed)}`));
    assert.match(deal, /with owner@cobalt\.example, cfo@cobalt\.example/);
  } finally {
    delete process.env.CRM_SHARE_SCOPE;
    await close(harness);
  }
});

test('an analyst, or a banker with no access to the folder, cannot share a deal file', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const form = (await financialsFile(harness, priya)).split('?');
  const item = form[1]?.split('=')[1] ?? '';
  const lena = await signIn(harness, 'lena');
  await connect(harness, lena);
  assert.equal((await get(harness, lena, `${form[0]}?item=${item}`)).status, 403);
  assert.equal((await post(harness, lena, form[0] ?? '', { item })).status, 403);
  const tom = await signIn(harness, 'tom');
  await connect(harness, tom);
  const refused = await post(harness, tom, form[0] ?? '', { item });
  assert.equal(refused.status, 400);
  const logged = harness.db
    .prepare("SELECT count(*) AS n FROM activities WHERE subject LIKE 'Shared %'")
    .get() as { n: number };
  assert.equal(logged.n, 0);
  await close(harness);
});

async function handOff(harness: Harness): Promise<{ tom: Browser; deal: string }> {
  const deal = linkedDeal(harness.seed);
  const tom = await signIn(harness, 'tom');
  const manager = actorOf(harness, emailOf('marcus'));
  const tomRow = harness.db.prepare('SELECT id FROM users WHERE email = ?').get(tom.email) as {
    id: string;
  };
  const row = harness.db.prepare('SELECT version FROM deals WHERE id = ?').get(deal) as {
    version: number;
  };
  run(harness.db, manager, 'deal.setOwner', { id: deal, ownerId: tomRow.id }, row.version);
  await connect(harness, tom);
  return { tom, deal };
}

test('the new owner copies the folder to their OneDrive and the deal follows it', async () => {
  const harness = await start();
  const { tom, deal } = await handOff(harness);
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const page = await text(await get(harness, tom, `/deals/${deal}`));
  assert.match(page, /Folder lives in Priya Nair's OneDrive\./);
  assert.match(page, /Copy folder to my OneDrive/);
  const other = await text(await get(harness, priya, `/deals/${deal}`));
  assert.doesNotMatch(other, /Copy folder to my OneDrive/);
  assert.equal((await post(harness, priya, `/deals/${deal}/files/copy`)).status, 403);
  const before = harness.db.prepare('SELECT * FROM record_folders').get() as {
    owner_user_id: string;
    item_id: string;
  };
  assert.equal((await post(harness, tom, `/deals/${deal}/files/copy`)).status, 303);
  const pending = harness.db.prepare('SELECT count(*) AS n FROM folder_copies').get() as {
    n: number;
  };
  assert.equal(pending.n, 1);
  const done = await text(await get(harness, tom, `/deals/${deal}`));
  assert.match(done, /The folder is now in your OneDrive/);
  const after = harness.db.prepare('SELECT * FROM record_folders').get() as {
    owner_user_id: string;
    item_id: string;
    drive_id: string;
  };
  assert.notEqual(after.owner_user_id, before.owner_user_id);
  assert.equal(after.drive_id, `demo-drive-${tom.email}`);
  assert.equal(
    (harness.db.prepare('SELECT count(*) AS n FROM folder_copies').get() as { n: number }).n,
    0,
  );
  const again = await text(await get(harness, tom, `/deals/${deal}`));
  assert.doesNotMatch(again, /Folder lives in/);
  assert.match(again, /Financials/);
  const original = await text(await get(harness, priya, `/deals/${deal}`));
  assert.match(original, /No access in OneDrive/);
  await close(harness);
});

test('a copy still running is reported and a failed one can be tried again', async () => {
  let mode: 'working' | 'failed' | null = 'working';
  const rule: Rule = (url) =>
    mode && url.startsWith('https://monitor.demo.test/')
      ? Response.json({ status: mode === 'working' ? 'inProgress' : 'failed' })
      : null;
  const harness = await start(rule);
  const { tom, deal } = await handOff(harness);
  await post(harness, tom, `/deals/${deal}/files/copy`);
  assert.match(await text(await get(harness, tom, `/deals/${deal}`)), /Copying the folder/);
  mode = 'failed';
  const failed = await text(await get(harness, tom, `/deals/${deal}`));
  assert.match(failed, /did not finish/);
  assert.match(failed, /Try copying again/);
  mode = null;
  assert.equal((await post(harness, tom, `/deals/${deal}/files/copy`)).status, 303);
  const waiting = harness.db.prepare('SELECT count(*) AS n FROM folder_copies').get() as {
    n: number;
  };
  assert.equal(waiting.n, 1);
  await close(harness);
});

test('email compose inserts a library link, or a link handed over by the share page', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const deal = linkedDeal(harness.seed);
  const compose = await text(await get(harness, priya, `/deals/${deal}/email`));
  assert.doesNotMatch(compose, /Insert library link/);
  assert.match(compose, /Library links are not offered because a recipient is outside/);
  const staff = new URLSearchParams({
    _find: 'library',
    library: '',
    _form: `/deals/${deal}/email`,
    _page: `/deals/${deal}/email`,
    to: 'colleague@cu-demo.test',
    subject: 'Hi',
    body: '',
  });
  const internal = await text(await get(harness, priya, `/deals/${deal}/email?${staff}`));
  assert.match(internal, /Insert library link/);
  const id = /<option value="([^"]+)"[^>]*>Marketing \/ Business banking one-pager\.pdf/.exec(
    internal,
  )?.[1];
  assert.ok(id);
  const query = new URLSearchParams({
    _find: 'library',
    library: id,
    _form: `/deals/${deal}/email`,
    _page: `/deals/${deal}/email`,
    to: 'colleague@cu-demo.test',
    subject: 'Hi',
    body: '',
  });
  const inserted = await text(await get(harness, priya, `/deals/${deal}/email?${query}`));
  assert.match(inserted, /Business banking one-pager\.pdf: https:\/\/sharepoint\.demo\.test/);
  const handed = new URLSearchParams({
    insertName: 'Statement.xlsx',
    insertUrl: 'https://sharepoint.demo.test/share/x',
  });
  const shared = await text(await get(harness, priya, `/deals/${deal}/email?${handed}`));
  assert.match(shared, /Statement\.xlsx: https:\/\/sharepoint\.demo\.test\/share\/x/);
  const unsafe = new URLSearchParams({ insertName: 'x', insertUrl: 'javascript:alert(1)' });
  const none = await text(await get(harness, priya, `/deals/${deal}/email?${unsafe}`));
  assert.doesNotMatch(none, /javascript:/);
  const foreign = new URLSearchParams({ insertName: 'Evil', insertUrl: 'https://evil.example/x' });
  const ignored = await text(await get(harness, priya, `/deals/${deal}/email?${foreign}`));
  assert.doesNotMatch(ignored, /Evil: https/);
  await close(harness);
});

test('library and file activity commands keep to their roles', () => {
  const db = freshDatabase();
  const input = {
    driveId: 'd',
    itemId: 'i',
    name: 'Library',
    webUrl: 'https://example.sharepoint.com/lib',
  };
  assert.equal(
    statusOf(() => run(db, BANKER, 'library.configure', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'library.configure', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'library.configure', input)),
    0,
  );
  const logInput = { object: 'deal', recordId: 'missing', action: 'uploaded', fileName: 'a.pdf' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'fileActivity.log', logInput)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'fileActivity.log', logInput)),
    404,
  );
  const copy = { id: 'missing', monitorUrl: 'https://crm.sharepoint.com/monitor/x' };
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'recordFolder.copyStart', copy)),
    404,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'recordFolder.copyStart', copy)),
    403,
  );
});

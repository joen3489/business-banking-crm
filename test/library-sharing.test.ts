import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { libraryEnabled, libraryScope, outlookScopes } from '../src/mail/consent.ts';
import { ADMIN, ANALYST, BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import { close, connect, emailOf, get, post, signIn, start, upload } from './files-harness.ts';
import type { Browser, Harness, Rule } from './files-harness.ts';

const text = async (response: Response) => response.text();
const linkedDeal = (seed: { deals: string[] }) => seed.deals[8] ?? '';
const BASE = 'openid profile offline_access User.Read Mail.Read';

test('the library scope is added only behind its own flag, and only two values are accepted', () => {
  assert.equal(outlookScopes({}), BASE);
  assert.equal(outlookScopes({ CRM_MS_LIBRARY: '0' }), BASE);
  assert.equal(outlookScopes({ CRM_MS_LIBRARY: '1' }), `${BASE} Sites.Selected`);
  const wide = { CRM_MS_LIBRARY: '1', CRM_MS_LIBRARY_SCOPE: 'Files.ReadWrite.All' };
  assert.equal(outlookScopes(wide), `${BASE} Files.ReadWrite.All`);
  assert.equal(libraryScope({}), 'Sites.Selected');
  assert.throws(() => libraryScope({ CRM_MS_LIBRARY_SCOPE: 'Sites.ReadWrite.All' }), /must be/);
  assert.throws(() => outlookScopes({ CRM_MS_LIBRARY: '1', CRM_MS_LIBRARY_SCOPE: 'x' }), /must be/);
  assert.equal(libraryEnabled({ mode: 'entra' }, {}), false);
  assert.equal(libraryEnabled({ mode: 'entra' }, { CRM_MS_LIBRARY: '1' }), true);
  assert.equal(libraryEnabled({ mode: 'demo' }, {}), true);
});

test('the server refuses to start with an unknown library scope', () => {
  const result = spawnSync('node', ['src/server.ts'], {
    env: {
      ...process.env,
      CRM_AUTH_MODE: 'local',
      CRM_DB_PATH: ':memory:',
      CRM_MS_LIBRARY_SCOPE: 'Sites.Read.All',
    },
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /CRM_MS_LIBRARY_SCOPE must be/);
});

async function asRole(actor: { id: string }, path: string): Promise<string> {
  const db = freshDatabase();
  const token = createSession(db, actor.id);
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { cookie: `crm_session=${token}` },
    });
    return await response.text();
  } finally {
    server.close();
  }
}

test('with the flag off the library page says so, and admins see the setting', async () => {
  const admin = await asRole(ADMIN, '/library');
  assert.match(admin, /The team library is not turned on yet\./);
  assert.match(admin, /CRM_MS_LIBRARY=1/);
  const banker = await asRole(BANKER, '/library');
  assert.match(banker, /not turned on yet/);
  assert.doesNotMatch(banker, /CRM_MS_LIBRARY/);
  assert.match(await asRole(ADMIN, '/admin/library'), /CRM_MS_LIBRARY=1/);
});

test('a connection from before the flag is asked to reconnect, and mail keeps running', async () => {
  const harness = await start((url, init) =>
    url.includes('login.microsoftonline.com') && String(init?.body).includes('Sites.Selected')
      ? Response.json({ error: 'consent_required' }, { status: 400 })
      : null,
  );
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const page = await text(await get(harness, priya, '/library'));
  assert.match(page, /Reconnect Outlook to turn on the team library/);
  assert.match(page, /href="\/me\/outlook"/);
  const active = harness.db
    .prepare("SELECT count(*) AS n FROM mail_connections WHERE status = 'active'")
    .get() as { n: number };
  assert.equal(active.n, 1);
  const files = await text(await get(harness, priya, `/deals/${linkedDeal(harness.seed)}`));
  assert.match(files, /Profit and loss|Financials/);
  await close(harness);
});

test('an admin searches SharePoint sites by name and picks a site and its library', async () => {
  const seen: { url: string; auth: string }[] = [];
  const rule: Rule = (url, init) => {
    if (url.includes('/sites')) {
      seen.push({ url, auth: new Headers(init?.headers).get('authorization') ?? '' });
    }
    return null;
  };
  const harness = await start(rule);
  const dana = await signIn(harness, 'dana');
  await connect(harness, dana);
  const none = await text(await get(harness, dana, '/admin/library?q=zzz'));
  assert.match(none, /No site matches that name/);
  const found = await text(await get(harness, dana, '/admin/library?q=bank'));
  assert.match(found, /Business Banking/);
  assert.doesNotMatch(found, /<script/);
  assert.ok(seen.some((call) => call.url.includes('/sites?search=bank')));
  assert.ok(seen.every((call) => call.auth === `Bearer demo-access:${dana.email}`));
  const drives = await text(
    await get(harness, dana, '/admin/library?q=bank&site=demo-site-business-banking'),
  );
  assert.match(drives, /Use Documents/);
  const picked = await post(harness, dana, '/admin/library', {
    siteId: 'demo-site-business-banking',
    driveId: 'demo-drive-team-library',
  });
  assert.equal(picked.status, 303);
  const row = harness.db.prepare('SELECT name, site_id FROM library_settings').get() as {
    name: string;
    site_id: string;
  };
  assert.equal(row.name, 'Business Banking - Documents');
  assert.equal(row.site_id, 'demo-site-business-banking');
  const wrong = await post(harness, dana, '/admin/library', {
    siteId: 'demo-site-intranet',
    driveId: 'demo-drive-team-library',
    expectedVersion: '1',
  });
  assert.equal(wrong.status, 400);
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  assert.equal((await get(harness, priya, '/admin/library?q=bank')).status, 403);
  await close(harness);
});

async function reassign(harness: Harness) {
  const deal = linkedDeal(harness.seed);
  const tomRow = harness.db.prepare('SELECT id FROM users WHERE email = ?').get(emailOf('tom')) as {
    id: string;
  };
  const marcus = harness.db
    .prepare('SELECT id, display_name, role FROM users WHERE email = ?')
    .get(emailOf('marcus')) as { id: string; display_name: string; role: 'manager' };
  const version = harness.db.prepare('SELECT version FROM deals WHERE id = ?').get(deal) as {
    version: number;
  };
  run(
    harness.db,
    { id: marcus.id, name: marcus.display_name, role: marcus.role },
    'deal.setOwner',
    { id: deal, ownerId: tomRow.id },
    version.version,
  );
  const folder = harness.db.prepare('SELECT id FROM record_folders').get() as { id: string };
  return { deal, folder: folder.id };
}

test('the old owner shares the folder with the new owner only; nobody else may', async () => {
  const bodies: string[] = [];
  const rule: Rule = (url, init) => {
    if (url.endsWith('/invite')) {
      bodies.push(String(init?.body));
    }
    return null;
  };
  const harness = await start(rule);
  const { deal } = await reassign(harness);
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  const marcus = await signIn(harness, 'marcus');
  const lena = await signIn(harness, 'lena');
  for (const person of [priya, tom, marcus, lena]) {
    await connect(harness, person);
  }
  const path = `/deals/${deal}/files/share-folder`;
  assert.match(
    await text(await get(harness, priya, `/deals/${deal}`)),
    /Share folder with Tom Reyes/,
  );
  assert.doesNotMatch(await text(await get(harness, tom, `/deals/${deal}`)), /Share folder with/);
  assert.equal((await post(harness, tom, path)).status, 403);
  assert.equal((await post(harness, lena, path)).status, 403);
  assert.equal((await post(harness, marcus, path)).status, 400);
  assert.equal(harness.db.prepare('SELECT count(*) AS n FROM folder_shares').get()?.n, 0);
  const before = await text(await get(harness, tom, `/deals/${deal}`));
  assert.match(before, /Copy folder to my OneDrive/);
  assert.equal((await post(harness, priya, path)).status, 303);
  const invite = JSON.parse(bodies.at(-1) ?? '{}') as {
    recipients: { email: string }[];
    roles: string[];
    sendInvitation: boolean;
  };
  assert.deepEqual(invite.recipients, [{ email: emailOf('tom') }]);
  assert.deepEqual(invite.roles, ['write']);
  assert.equal(invite.sendInvitation, false);
  const shares = harness.db
    .prepare('SELECT shared_with_user_id, shared_by FROM folder_shares')
    .all();
  assert.equal(shares.length, 1);
  const after = await text(await get(harness, tom, `/deals/${deal}`));
  assert.match(after, /Shared folder [^<]* with Tom Reyes/);
  assert.match(after, /Shared with Tom Reyes\./);
  assert.doesNotMatch(await text(await get(harness, priya, `/deals/${deal}`)), /Share folder with/);
  await close(harness);
});

test('Graph sends its own invitation email only when CRM_SHARE_NOTIFY=1', async () => {
  const bodies: string[] = [];
  const rule: Rule = (url, init) => {
    if (url.endsWith('/invite')) {
      bodies.push(String(init?.body));
    }
    return null;
  };
  process.env.CRM_SHARE_NOTIFY = '1';
  const harness = await start(rule);
  try {
    const { deal } = await reassign(harness);
    const priya = await signIn(harness, 'priya');
    await connect(harness, priya);
    await post(harness, priya, `/deals/${deal}/files/share-folder`);
    assert.match(bodies[0] ?? '', /"sendInvitation":true/);
  } finally {
    delete process.env.CRM_SHARE_NOTIFY;
    await close(harness);
  }
});

test('recordFolder.share is refused to analysts and to people who are not the holder or a manager', async () => {
  const harness = await start();
  const { folder } = await reassign(harness);
  const db = harness.db;
  assert.equal(
    statusOf(() => run(db, ANALYST, 'recordFolder.share', { id: folder })),
    403,
  );
  const tom = db
    .prepare('SELECT id, display_name, role FROM users WHERE email = ?')
    .get(emailOf('tom')) as { id: string; display_name: string; role: 'banker' };
  const asTom = { id: tom.id, name: tom.display_name, role: tom.role };
  assert.equal(
    statusOf(() => run(db, asTom, 'recordFolder.share', { id: folder })),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'recordFolder.share', { id: 'missing' })),
    404,
  );
  const dana = db
    .prepare('SELECT id, display_name, role FROM users WHERE email = ?')
    .get(emailOf('dana')) as { id: string; display_name: string; role: 'admin' };
  const asDana = { id: dana.id, name: dana.display_name, role: dana.role };
  run(db, asDana, 'recordFolder.share', { id: folder });
  run(db, asDana, 'recordFolder.share', { id: folder });
  assert.equal((db.prepare('SELECT count(*) AS n FROM folder_shares').get() as { n: number }).n, 1);
  await close(harness);
});

async function shareWithFolder(
  harness: Harness,
  priya: Browser,
  prefix: string,
  id: string,
  who: string,
) {
  assert.equal((await post(harness, priya, `${prefix}/${id}/files/create`)).status, 303);
  await upload(harness, priya, `${prefix}/${id}/files/upload`, {
    name: 'Notes.txt',
    bytes: new Uint8Array(40),
  });
  const panel = await text(await get(harness, priya, `${prefix}/${id}`));
  const item = /files\/share\?item=([^"]+)"/.exec(panel)?.[1] ?? '';
  assert.ok(item, `${who} folder has a Share button`);
  const form = await text(await get(harness, priya, `${prefix}/${id}/files/share?item=${item}`));
  assert.match(form, /never public/);
  return item;
}

test('company and contact folders share links the same way, never anonymous', async () => {
  const bodies: string[] = [];
  const rule: Rule = (url, init) => {
    if (url.includes('/createLink')) {
      bodies.push(String(init?.body));
    }
    return null;
  };
  process.env.CRM_SHARE_SCOPE = 'anonymous';
  const harness = await start(rule);
  try {
    const company = harness.seed.companies[1] ?? '';
    const contact = harness.seed.contacts[1]?.[0] ?? '';
    const priya = await signIn(harness, 'priya');
    const tom = await signIn(harness, 'tom');
    const lena = await signIn(harness, 'lena');
    await connect(harness, priya);
    await connect(harness, tom);
    for (const [prefix, id, label] of [
      ['/companies', company, 'company'],
      ['/contacts', contact, 'contact'],
    ] as const) {
      const item = await shareWithFolder(harness, priya, prefix, id, label);
      const made = await post(harness, priya, `${prefix}/${id}/files/share`, { item });
      assert.equal(made.status, 200);
      const page = await text(made);
      assert.match(page, /https:\/\/sharepoint\.demo\.test\/share\//);
      assert.match(page, new RegExp(`${prefix}/${id}/email\\?insertName`));
      const record = await text(await get(harness, priya, `${prefix}/${id}`));
      assert.match(record, /Shared Notes\.txt with people in the credit union/);
      assert.equal((await post(harness, tom, `${prefix}/${id}/files/share`, { item })).status, 400);
      assert.equal(
        (await post(harness, lena, `${prefix}/${id}/files/share`, { item })).status,
        403,
      );
    }
    assert.equal(bodies.length, 2);
    assert.ok(
      bodies.every((body) => /"scope":"organization"/.test(body) && !/anonymous/.test(body)),
    );
  } finally {
    delete process.env.CRM_SHARE_SCOPE;
    await close(harness);
  }
});

test('demo walkthrough: search, pick, share with the new owner, who then opens the folder', async () => {
  const harness = await start();
  const { deal } = await reassign(harness);
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  await connect(harness, priya);
  await connect(harness, tom);
  assert.match(await text(await get(harness, tom, `/deals/${deal}`)), /No access in OneDrive/);
  await post(harness, priya, `/deals/${deal}/files/share-folder`);
  const opened = await text(await get(harness, tom, `/deals/${deal}`));
  assert.doesNotMatch(opened, /No access in OneDrive/);
  assert.match(opened, /Financials/);
  await close(harness);
});

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { LOCAL_CSRF_TOKEN } from '../src/auth/actor.ts';
import {
  assertTimeZone,
  configuredTimeZone,
  localInputToUtc,
  localTimeText,
  utcToLocalInput,
} from '../src/domain/time-zone.ts';
import { createApp } from '../src/http/app.ts';
import { BANKER, freshDatabase, run } from './helpers.ts';

const NEW_YORK = 'America/New_York';

test('local times convert to UTC and back, across winter and summer offsets', () => {
  assert.equal(localInputToUtc('2026-01-15T09:30', NEW_YORK), '2026-01-15T14:30:00.000Z');
  assert.equal(localInputToUtc('2026-07-15T09:30', NEW_YORK), '2026-07-15T13:30:00.000Z');
  for (const local of ['2026-01-15T09:30', '2026-07-15T09:30', '2026-11-01T00:30']) {
    assert.equal(utcToLocalInput(localInputToUtc(local, NEW_YORK), NEW_YORK), local);
  }
  assert.equal(localTimeText('2026-07-15T13:30:00.000Z', NEW_YORK), '2026-07-15 09:30');
});

test('conversions hold across a daylight-saving change', () => {
  // US clocks spring forward on 2026-03-08 at 02:00 and fall back on 2026-11-01 at 02:00.
  assert.equal(localInputToUtc('2026-03-08T01:30', NEW_YORK), '2026-03-08T06:30:00.000Z');
  assert.equal(localInputToUtc('2026-03-08T03:30', NEW_YORK), '2026-03-08T07:30:00.000Z');
  assert.equal(localInputToUtc('2026-03-08T02:30', NEW_YORK), '2026-03-08T07:30:00.000Z');
  assert.equal(localInputToUtc('2026-11-01T00:30', NEW_YORK), '2026-11-01T04:30:00.000Z');
  assert.equal(localInputToUtc('2026-11-01T03:30', NEW_YORK), '2026-11-01T08:30:00.000Z');
  assert.equal(utcToLocalInput('2026-03-08T07:30:00.000Z', NEW_YORK), '2026-03-08T03:30');
  assert.equal(utcToLocalInput('2026-11-01T06:30:00.000Z', NEW_YORK), '2026-11-01T01:30');
});

test('other shapes pass through, and the zone name is validated', () => {
  assert.equal(localInputToUtc('2026-03-01', NEW_YORK), '2026-03-01');
  assert.equal(localInputToUtc('2026-03-01T10:00:00.000Z', NEW_YORK), '2026-03-01T10:00:00.000Z');
  assert.equal(assertTimeZone('Europe/Paris'), 'Europe/Paris');
  assert.throws(() => assertTimeZone('Mars/Olympus'), /CRM_TIME_ZONE/);
  assert.equal(configuredTimeZone({}), NEW_YORK);
  assert.equal(configuredTimeZone({ CRM_TIME_ZONE: 'Asia/Tokyo' }), 'Asia/Tokyo');
});

async function withLocalApp(
  body: (
    get: (path: string) => Promise<Response>,
    post: (path: string, fields: Record<string, string>) => Promise<Response>,
    db: ReturnType<typeof freshDatabase>,
  ) => Promise<void>,
) {
  const db = freshDatabase();
  const server = createApp(db, 'local');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await body(
      (path) => fetch(base + path, { redirect: 'manual' }),
      (path, fields) =>
        fetch(base + path, {
          method: 'POST',
          redirect: 'manual',
          headers: { origin: base },
          body: new URLSearchParams({
            _csrf: LOCAL_CSRF_TOKEN,
            idempotencyKey: crypto.randomUUID(),
            ...fields,
          }),
        }),
      db,
    );
  } finally {
    server.close();
  }
}

test('the quick-log default shows local time and a posted time is stored as UTC', async () => {
  process.env.CRM_TIME_ZONE = 'Pacific/Kiritimati';
  try {
    await withLocalApp(async (get, post, db) => {
      const company = run(db, BANKER, 'company.create', { legalName: 'Acme Bakery LLC' }).id;
      const before = utcToLocalInput(new Date().toISOString());
      const text = await (await get(`/companies/${company}`)).text();
      const after = utcToLocalInput(new Date().toISOString());
      const shown = /name="occurredAt"[^>]*value="([^"]*)"/.exec(text)?.[1] ?? '';
      assert.ok([before, after].includes(shown), `${shown} is local now`);
      assert.notEqual(shown.slice(0, 13), new Date().toISOString().slice(0, 13));
      const logged = await post('/activities/log/note', {
        companyId: company,
        subject: 'Zone check',
        occurredAt: '2026-06-10T09:00',
      });
      assert.equal(logged.status, 303);
      const row = db.prepare('SELECT occurred_at FROM activities').get() as { occurred_at: string };
      assert.equal(row.occurred_at, '2026-06-09T19:00:00.000Z');
      const page = await (await get(`/companies/${company}`)).text();
      assert.match(page, /Jun 10(, \d{4})?, 9:00 AM/);
    });
  } finally {
    delete process.env.CRM_TIME_ZONE;
  }
});

test('the search box shows the current query on the results page', async () => {
  await withLocalApp(async (get) => {
    const text = await (await get('/search?q=%22acme%22%20bakery')).text();
    assert.match(text, /type="search"[^>]*value="&quot;acme&quot; bakery"/);
    assert.doesNotMatch(await (await get('/')).text(), /type="search"[^>]*value="[^"]/);
  });
});

test('the contacts CSV follows the filters and ignores paging', async () => {
  await withLocalApp(async (get, _post, db) => {
    run(db, BANKER, 'contact.create', {
      firstName: 'Pat',
      lastName: 'Lee',
      email: 'pat@acme.test',
    });
    run(db, BANKER, 'contact.create', { firstName: 'Sam', lastName: 'Roe' });
    const all = await get('/contacts.csv?page=2');
    assert.equal(all.status, 200);
    assert.match(all.headers.get('content-type') ?? '', /text\/csv/);
    const text = await all.text();
    assert.match(text, /^Name,Title,Companies,Email,Phone,Owner,Archived/);
    assert.match(text, /Pat Lee/);
    assert.match(text, /Sam Roe/);
    const filtered = await (await get('/contacts.csv?q=pat')).text();
    assert.match(filtered, /Pat Lee/);
    assert.doesNotMatch(filtered, /Sam Roe/);
    assert.match(await (await get('/contacts')).text(), /href="\/contacts\.csv\?/);
  });
});

test('an empty membership panel collapses to one line', async () => {
  await withLocalApp(async (get, _post, db) => {
    const company = run(db, BANKER, 'company.create', { legalName: 'Acme Bakery LLC' }).id;
    const text = await (await get(`/companies/${company}`)).text();
    assert.match(text, /empty-row[^]*No membership recorded/);
    assert.doesNotMatch(text, /No membership history/);
  });
});

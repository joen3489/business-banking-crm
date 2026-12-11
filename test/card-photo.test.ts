import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { ocrStartupLine, readCardPhoto } from '../src/cards/ocr.ts';
import { PHOTO_TTL_MS, findPhoto, storePhoto, sweepPhotos } from '../src/cards/photo-store.ts';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { createApp } from '../src/http/app.ts';
import { close, connect, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const FAKE = join(FIXTURES, 'fake-ocr.mjs');
const LOG = join(tmpdir(), 'crm-fake-ocr.log');
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 7),
]);
const saved = { ...process.env };
let photos = '';

before(() => {
  photos = mkdtempSync(join(tmpdir(), 'crm-photos-test-'));
  process.env.CRM_CARD_PHOTOS_DIR = photos;
});
beforeEach(() => {
  rmSync(photos, { recursive: true, force: true });
  mkdirSync(photos);
});
after(() => {
  process.env = saved;
  rmSync(photos, { recursive: true, force: true });
});

function ocrOn(command: string): void {
  process.env.CRM_OCR = '1';
  process.env.CRM_OCR_COMMAND = command;
}

function ocrOff(): void {
  delete process.env.CRM_OCR;
  delete process.env.CRM_OCR_COMMAND;
}

function postCard(
  harness: Harness,
  who: Browser,
  path: string,
  fields: Record<string, string>,
  photo?: { name: string; bytes: Uint8Array },
) {
  const form = new FormData();
  form.set('_csrf', who.csrf);
  form.set('idempotencyKey', crypto.randomUUID());
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }
  if (photo) {
    form.set('photo', new Blob([Buffer.from(photo.bytes)]), photo.name);
  }
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: who.cookie, 'sec-fetch-site': 'same-origin' },
    body: form,
  });
}

const waiting = () =>
  readdirSync(photos, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());

function fileLogs(harness: Harness): number {
  const row = harness.db
    .prepare("SELECT count(*) AS n FROM activities WHERE subject LIKE '%Business card Wes%'")
    .get() as { n: number };
  return row.n;
}

function tokenOf(page: string): string {
  return /name="photoToken" value="([0-9a-f]{32})"/.exec(page)?.[1] ?? '';
}

test('the reader is called with an argument list, so a path with a semicolon is never run', async () => {
  ocrOn(FAKE);
  const marker = join(tmpdir(), 'crm-ocr-injected');
  rmSync(marker, { force: true });
  rmSync(LOG, { force: true });
  const path = `/tmp/card; touch ${marker}; echo $(id).png`;
  const result = await readCardPhoto(path);
  assert.equal(result.status, 'ok');
  assert.equal(existsSync(marker), false);
  const call = JSON.parse(readFileSync(LOG, 'utf8').trim().split('\n').at(-1) ?? '{}');
  assert.deepEqual(call.argv, [path, 'stdout']);
  assert.equal(call.threads, '1');
  assert.ok(call.lang);
  ocrOff();
});

test('the reader says why it could not read: off, missing, slow, or failing', async () => {
  assert.deepEqual(await readCardPhoto('/tmp/x.png'), { status: 'off' });
  ocrOn(join(FIXTURES, 'no-such-reader'));
  assert.deepEqual(await readCardPhoto('/tmp/x.png'), { status: 'missing' });
  ocrOn(join(FIXTURES, 'fake-ocr-slow.mjs'));
  assert.deepEqual(await readCardPhoto('/tmp/x.png', process.env, 300), { status: 'timeout' });
  ocrOn(join(FIXTURES, 'fake-ocr-broken.mjs'));
  assert.deepEqual(await readCardPhoto('/tmp/x.png'), { status: 'failed' });
  ocrOff();
});

test('the startup line says whether reading is on and the program was found', async () => {
  assert.match(await ocrStartupLine(), /is off/);
  ocrOn(FAKE);
  assert.match(await ocrStartupLine(), /is on, using/);
  ocrOn(join(FIXTURES, 'no-such-reader'));
  assert.match(await ocrStartupLine(), /was not found/);
  ocrOff();
});

test('a photo is checked by its bytes, expires after an hour and is only for its owner', async () => {
  const stored = await storePhoto(
    'user-1',
    (async function* () {
      yield PNG;
    })(),
  );
  assert.ok(stored);
  assert.equal(findPhoto('user-1', stored.token)?.kind, 'png');
  assert.equal(findPhoto('user-2', stored.token), null);
  assert.equal(findPhoto('user-1', '../../etc/passwd'), null);
  await assert.rejects(
    storePhoto(
      'user-1',
      (async function* () {
        yield Buffer.from('<html>not a picture</html>');
      })(),
    ),
    /JPEG, PNG, HEIC or WebP/,
  );
  assert.equal(
    await storePhoto(
      'user-1',
      (async function* () {
        yield new Uint8Array(0);
      })(),
    ),
    null,
  );
  const old = new Date(Date.now() - PHOTO_TTL_MS - 60_000);
  utimesSync(stored.path, old, old);
  sweepPhotos();
  assert.equal(existsSync(stored.path), false);
});

test('a photo read for its text goes to the contact folder on save, then the copy on the server is gone', async () => {
  ocrOn(FAKE);
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const form = await (await get(harness, priya, '/cards/new')).text();
  assert.match(form, /type="file" name="photo" accept="image\/\*" capture="environment"/);
  assert.match(form, /enctype="multipart\/form-data"/);
  const read = await postCard(
    harness,
    priya,
    '/cards/read',
    { cardText: '', companyId: '' },
    {
      name: 'card.png',
      bytes: PNG,
    },
  );
  const review = await read.text();
  assert.equal(read.status, 200);
  assert.match(review, /Wes/);
  assert.match(review, /saved to this contact's OneDrive folder/);
  const token = tokenOf(review);
  assert.ok(token);
  assert.equal(waiting().length, 1);
  const logsBefore = fileLogs(harness);
  const saved = await post(harness, priya, '/cards', {
    firstName: 'Wes',
    lastName: 'Hartigan',
    email0: 'wes.hartigan@brindlecreekbakery.test',
    followUp: 'on',
    photoToken: token,
  });
  assert.equal(saved.status, 303);
  const location = saved.headers.get('location') ?? '';
  assert.match(location, /cardPhoto=kept/);
  assert.equal(waiting().length, 0);
  assert.ok(
    harness.drive.some((call) =>
      /Business%20card%20Wes%20Hartigan%20\d{4}-\d\d-\d\d\.png/.test(call.url),
    ),
  );
  assert.equal(fileLogs(harness) - logsBefore, 1);
  assert.match(
    await (await get(harness, priya, location)).text(),
    /photo is in the contact&#39;s OneDrive folder/,
  );
  await close(harness);
  ocrOff();
});

test('a reader that fails keeps the photo, asks for pasted text, and never answers 500', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const attempt = async (note: RegExp) => {
    const reply = await postCard(
      harness,
      priya,
      '/cards/read',
      { cardText: '', companyId: '' },
      {
        name: 'card.jpg',
        bytes: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]),
      },
    );
    const page = await reply.text();
    assert.equal(reply.status, 400);
    assert.match(page, note);
    assert.match(page, /Paste the card text/);
    return tokenOf(page);
  };
  await attempt(/Reading text from photos is not turned on/);
  ocrOn(join(FIXTURES, 'no-such-reader'));
  await attempt(/not installed on the server/);
  ocrOn(join(FIXTURES, 'fake-ocr-broken.mjs'));
  const token = await attempt(/could not read this photo/);
  assert.ok(token);
  const pasted = await postCard(harness, priya, '/cards/read', {
    cardText: 'Wes Hartigan\nwes@brindlecreekbakery.test',
    photoToken: token,
    companyId: '',
  });
  assert.equal(pasted.status, 200);
  assert.equal(tokenOf(await pasted.text()), token);
  ocrOff();
  await close(harness);
});

test('a photo posted without the CSRF token first is refused and nothing is written', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const before = waiting().length;
  const form = new FormData();
  form.set('photo', new Blob([PNG]), 'card.png');
  form.set('_csrf', priya.csrf);
  const reply = await fetch(`${harness.base}/cards/read`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: priya.cookie, 'sec-fetch-site': 'same-origin' },
    body: form,
  });
  assert.equal(reply.status, 403);
  assert.equal(waiting().length, before);
  await close(harness);
});

test('a card with an account number is refused, OneDrive is not called, and the photo waits for the fix', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const read = await postCard(
    harness,
    priya,
    '/cards/read',
    { cardText: 'x y\nx@y.test', companyId: '' },
    {
      name: 'c.png',
      bytes: PNG,
    },
  );
  const token = tokenOf(await read.text());
  const calls = harness.drive.length;
  const saved = await post(harness, priya, '/cards', {
    firstName: 'Acct 123456789012',
    lastName: 'Holder',
    email0: 'holder@example.test',
    photoToken: token,
  });
  assert.notEqual(saved.status, 500);
  assert.equal(harness.drive.length, calls);
  assert.equal(waiting().length, 1);
  await close(harness);
});

test('with OneDrive files off the photo is read but not kept, and the page says so', async () => {
  ocrOn(FAKE);
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  const server = createApp(db, 'local');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const opened = await (await fetch(`${base}/cards/new`)).text();
  assert.match(opened, /The photo is not kept because OneDrive files are off/);
  const csrf = /name="_csrf" value="([^"]+)"/.exec(opened)?.[1] ?? '';
  const form = new FormData();
  form.set('_csrf', csrf);
  form.set('cardText', '');
  form.set('photo', new Blob([PNG]), 'card.png');
  const reply = await fetch(`${base}/cards/read`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin' },
    body: form,
  });
  const review = await reply.text();
  assert.equal(reply.status, 200);
  assert.match(review, /Hartigan/);
  assert.match(review, /The photo is not kept because OneDrive files are off/);
  assert.equal(waiting().length, 0);
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  ocrOff();
});

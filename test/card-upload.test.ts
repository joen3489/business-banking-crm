import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { close, connect, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 7),
]);
const MESSAGE = /JPEG, PNG, HEIC or WebP/;
const saved = { ...process.env };
let photos = '';

before(() => {
  photos = mkdtempSync(join(tmpdir(), 'crm-upload-test-'));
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

const waiting = () =>
  readdirSync(photos, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

/** A multipart post that fails the test, instead of hanging it, when the server never answers. */
function send(
  harness: Harness,
  who: Browser,
  body: BodyInit,
  headers: Record<string, string> = {},
) {
  return fetch(`${harness.base}/cards/read`, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
    headers: { cookie: who.cookie, 'sec-fetch-site': 'same-origin', ...headers },
    body,
  });
}

function cardForm(who: Browser, text = 'Wes Hartigan\nwes@brindlecreekbakery.test'): FormData {
  const form = new FormData();
  form.set('_csrf', who.csrf);
  form.set('cardText', text);
  return form;
}

function tokenOf(page: string): string {
  return /name="photoToken" value="([0-9a-f]{32})"/.exec(page)?.[1] ?? '';
}

async function setup() {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  return { harness, priya };
}

test('a refused photo, of any kind or size, gets the error page with the typed text kept', async () => {
  const { harness, priya } = await setup();
  const wrong: [string, Buffer<ArrayBuffer>][] = [
    ['tiny.pdf', Buffer.from('%PDF-1.7 not a picture')],
    ['scan.pdf', Buffer.concat([Buffer.from('%PDF-1.7 scan'), Buffer.alloc(200 * 1024, 65)])],
    ['card.gif', Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(300, 1)])],
  ];
  for (const [name, bytes] of wrong) {
    const form = cardForm(priya);
    form.set('photo', new Blob([bytes]), name);
    const reply = await send(harness, priya, form);
    const page = await reply.text();
    assert.equal(reply.status, 400, name);
    assert.match(page, MESSAGE, name);
    assert.match(page, /Wes Hartigan/, `${name} keeps the typed text`);
    assert.deepEqual(waiting(), [], name);
  }
  await close(harness);
});

test('an oversize text part (any field) after a photo gets the error page and leaves no photo behind', async () => {
  const { harness, priya } = await setup();
  const form = new FormData();
  form.set('_csrf', priya.csrf);
  form.set('photo', new Blob([PNG]), 'ok.png');
  form.set('note', 'x'.repeat(17 * 1024));
  const reply = await send(harness, priya, form);
  assert.equal(reply.status, 400);
  assert.match(await reply.text(), /The upload was not understood/);
  assert.deepEqual(waiting(), []);
  const text = cardForm(priya, 'y'.repeat(70 * 1024));
  text.set('photo', new Blob([PNG]), 'ok.png');
  assert.equal((await send(harness, priya, text)).status, 400);
  assert.deepEqual(waiting(), []);
  await close(harness);
});

test('a malformed upload gets the error page, not a hang', async () => {
  const { harness, priya } = await setup();
  const head = `--b\r\nContent-Disposition: form-data; name="_csrf"\r\n\r\n${priya.csrf}\r\n`;
  const cut = `${head}--b\r\nContent-Disposition: form-data; name="cardText"\r\n\r\nWes Hart`;
  const reply = await send(harness, priya, cut, {
    'content-type': 'multipart/form-data; boundary=b',
  });
  assert.equal(reply.status, 400);
  assert.match(await reply.text(), /The upload was not understood/);
  await close(harness);
});

test('only one photo part is taken per request, and a failure after a photo deletes it', async () => {
  const { harness, priya } = await setup();
  const two = cardForm(priya);
  for (let index = 0; index < 3; index += 1) {
    two.append('photo', new Blob([PNG]), `c${index}.png`);
  }
  const refused = await send(harness, priya, two);
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /one photo at a time/);
  assert.deepEqual(waiting(), []);
  const mixed = cardForm(priya);
  mixed.append('photo', new Blob([PNG]), 'ok.png');
  mixed.append('photo', new Blob([Buffer.from('%PDF-1.7 not a picture')]), 'bad.pdf');
  const wrong = await send(harness, priya, mixed);
  assert.equal(wrong.status, 400);
  assert.deepEqual(waiting(), []);
  await close(harness);
});

test('a new photo replaces the one the page carried; a failed post keeps the carried one', async () => {
  const { harness, priya } = await setup();
  const first = cardForm(priya, '');
  first.set('photo', new Blob([PNG]), 'a.png');
  const firstToken = tokenOf(await (await send(harness, priya, first)).text());
  assert.ok(firstToken);
  assert.equal(waiting().length, 1);
  const failing = cardForm(priya);
  failing.set('photoToken', firstToken);
  failing.set('photo', new Blob([Buffer.from('%PDF-1.7 not a picture')]), 'bad.pdf');
  assert.equal((await send(harness, priya, failing)).status, 400);
  assert.deepEqual(waiting(), [`${firstToken}.png`]);
  const second = cardForm(priya);
  second.set('photoToken', firstToken);
  second.set('photo', new Blob([PNG]), 'b.png');
  const secondToken = tokenOf(await (await send(harness, priya, second)).text());
  assert.ok(secondToken);
  assert.notEqual(secondToken, firstToken);
  assert.deepEqual(waiting(), [`${secondToken}.png`]);
  await close(harness);
});

test('a photo over 15 MB and a request over the cap are refused with the page, leaving nothing', async () => {
  const { harness, priya } = await setup();
  const big = cardForm(priya);
  big.set('photo', new Blob([PNG, Buffer.alloc(16 * 1024 * 1024, 1)]), 'big.png');
  const bigReply = await send(harness, priya, big);
  assert.equal(bigReply.status, 413);
  assert.match(await bigReply.text(), /15 MB/);
  const crowded = cardForm(priya);
  crowded.append('extra', new Blob([Buffer.alloc(8 * 1024 * 1024, 1)]), 'one.bin');
  crowded.append('extra', new Blob([Buffer.alloc(8 * 1024 * 1024, 1)]), 'two.bin');
  const crowdedReply = await send(harness, priya, crowded);
  assert.equal(crowdedReply.status, 413);
  assert.match(await crowdedReply.text(), /too large/);
  assert.deepEqual(waiting(), []);
  await close(harness);
});

test('a multipart card without a valid CSRF field is refused whatever else it holds', async () => {
  const { harness, priya } = await setup();
  const none = new FormData();
  none.set('cardText', 'Wes Hartigan\nwes@brindlecreekbakery.test');
  const noneReply = await send(harness, priya, none);
  assert.equal(noneReply.status, 403);
  assert.doesNotMatch(await noneReply.text(), /Review the card/);
  const wrong = cardForm(priya);
  wrong.set('_csrf', 'not-the-token');
  assert.equal((await send(harness, priya, wrong)).status, 403);
  const late = new FormData();
  late.set('cardText', 'Wes Hartigan');
  late.set('_csrf', priya.csrf);
  assert.equal((await send(harness, priya, late)).status, 200);
  await close(harness);
});

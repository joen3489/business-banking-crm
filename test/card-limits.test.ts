import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { MAX_CONCURRENT_READS, ocrMessage, readCardPhoto } from '../src/cards/ocr.ts';
import { cardSavedNotice } from '../src/http/pages/card-new.ts';
import { close, connect, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 7),
]);
const saved = { ...process.env };
let photos = '';

before(() => {
  photos = mkdtempSync(join(tmpdir(), 'crm-limits-test-'));
  process.env.CRM_CARD_PHOTOS_DIR = photos;
});
beforeEach(() => {
  rmSync(photos, { recursive: true, force: true });
  mkdirSync(photos);
});
afterEach(() => {
  delete process.env.CRM_OCR;
  delete process.env.CRM_OCR_COMMAND;
});
after(() => {
  process.env = saved;
  rmSync(photos, { recursive: true, force: true });
});

function ocrOn(fixture: string): void {
  process.env.CRM_OCR = '1';
  process.env.CRM_OCR_COMMAND = join(FIXTURES, fixture);
}

const waiting = () =>
  readdirSync(photos, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());

function postPhoto(harness: Harness, who: Browser, fields: Record<string, string> = {}) {
  const form = new FormData();
  form.set('_csrf', who.csrf);
  form.set('cardText', fields.cardText ?? '');
  form.set('photo', new Blob([PNG]), 'card.png');
  return fetch(`${harness.base}/cards/read`, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
    headers: { cookie: who.cookie, 'sec-fetch-site': 'same-origin' },
    body: form,
  });
}

test('only two readers run at once; others are told reading is busy, and the slots come back', async () => {
  ocrOn('fake-ocr-slow.mjs');
  const runs = await Promise.all(
    [1, 2, 3].map(() => readCardPhoto('/tmp/x.png', process.env, 400)),
  );
  const statuses = runs.map((run) => run.status).sort();
  assert.deepEqual(statuses, ['busy', 'timeout', 'timeout']);
  assert.equal(MAX_CONCURRENT_READS, 2);
  assert.match(ocrMessage({ status: 'busy' }) ?? '', /busy/);
  assert.equal((await readCardPhoto('/tmp/x.png', process.env, 300)).status, 'timeout');
});

test('output past the limit is a failure, not a timeout', async () => {
  ocrOn('fake-ocr-flood.mjs');
  assert.deepEqual(await readCardPhoto('/tmp/x.png'), { status: 'failed' });
});

test('a busy reader answers the photo with the busy message and keeps the photo', async () => {
  ocrOn('fake-ocr-slow.mjs');
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const holding = [1, 2].map(() => readCardPhoto('/tmp/x.png', process.env, 1500));
  const reply = await postPhoto(harness, priya);
  const page = await reply.text();
  assert.equal(reply.status, 400);
  assert.match(page, /reading is busy right now/i);
  assert.match(page, /name="photoToken" value="[0-9a-f]{32}"/);
  await Promise.all(holding);
  await close(harness);
});

test('card text past 8,192 characters is cut with a notice, for a form, an upload and a photo', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const long = `Wes Hartigan\n${'Filler line of text\n'.repeat(900)}tail.person@brindlecreekbakery.test`;
  const notice = /Only the first 8,192 characters of the card text were read/;
  const plain = await (await post(harness, priya, '/cards/read', { cardText: long })).text();
  assert.match(plain, notice);
  assert.doesNotMatch(plain, /tail\.person@/);
  const upload = await (await postPhoto(harness, priya, { cardText: long })).text();
  assert.match(upload, notice);
  ocrOn('fake-ocr-long.mjs');
  const photo = await (await postPhoto(harness, priya)).text();
  assert.match(photo, notice);
  assert.doesNotMatch(photo, /zed\.tail@/);
  const short = await (
    await post(harness, priya, '/cards/read', { cardText: 'Wes Hartigan' })
  ).text();
  assert.doesNotMatch(short, notice);
  await close(harness);
});

test('the contact page never repeats text from the address; reason codes give fixed sentences', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const contact = harness.db.prepare('SELECT id FROM contacts LIMIT 1').get() as { id: string };
  const open = async (photo: string) => {
    const query = new URLSearchParams({ cardSaved: '2026-12-15', cardPhoto: photo });
    return (await get(harness, priya, `/contacts/${contact.id}?${query}`)).text();
  };
  const noticeOf = (page: string) => /<p class="notice" role="status">([^<]*)<\/p>/.exec(page)?.[1];
  const hostile = noticeOf(await open('failed:Call 800-555-0100 for a refund'));
  assert.equal(hostile, 'Card saved. Follow-up due Dec 15, 2026.');
  assert.match(
    await open('failed:refused'),
    /The photo was not kept because OneDrive refused it\./,
  );
  assert.match(await open('failed:not-connected'), /because Outlook is not connected\./);
  assert.match(await open('failed:name'), /because its file name looked like an account number\./);
  const url = new URL('http://x.test/?cardSaved=none&cardPhoto=failed:%3Cb%3Eevil');
  assert.doesNotMatch(String(cardSavedNotice(url)?.value), /evil/);
  await close(harness);
});

test('a card saved with no Outlook connection says why the photo was not kept, by code', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const read = await (await postPhoto(harness, priya, { cardText: 'Wes Hartigan' })).text();
  const token = /name="photoToken" value="([0-9a-f]{32})"/.exec(read)?.[1] ?? '';
  assert.ok(token);
  const saved = await post(harness, priya, '/cards', {
    firstName: 'Wes',
    lastName: 'Hartigan',
    photoToken: token,
  });
  assert.equal(saved.status, 303);
  assert.match(saved.headers.get('location') ?? '', /cardPhoto=failed%3Anot-connected/);
  assert.equal(waiting().length, 0);
  await close(harness);
});

test('a photo whose text shows an account number is discarded, never uploaded, and the banker is told', async () => {
  ocrOn('fake-ocr-account.mjs');
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await connect(harness, priya);
  const calls = harness.drive.length;
  const reply = await postPhoto(harness, priya);
  const page = await reply.text();
  assert.equal(reply.status, 400);
  assert.match(
    page,
    /The photo was not kept because it shows an account, routing or Social Security number/,
  );
  assert.doesNotMatch(page, /4417123456789/);
  assert.doesNotMatch(page, /name="photoToken" value="[0-9a-f]{32}"/);
  assert.equal(waiting().length, 0);
  assert.equal(harness.drive.length, calls);
  await close(harness);
});

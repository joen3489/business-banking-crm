import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import {
  MAX_PENDING_PHOTOS,
  PHOTO_TTL_MS,
  findPhoto,
  storePhoto,
  sweepPhotos,
} from '../src/cards/photo-store.ts';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 7),
]);
const saved = { ...process.env };
let photos = '';

before(() => {
  photos = mkdtempSync(join(tmpdir(), 'crm-store-test-'));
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

async function store(userId: string) {
  const stored = await storePhoto(
    userId,
    (async function* () {
      yield PNG;
    })(),
  );
  assert.ok(stored);
  return stored;
}

function ageBy(path: string, ms: number): void {
  const at = new Date(Date.now() - ms);
  utimesSync(path, at, at);
}

const folderOf = (userId: string) =>
  join(photos, createHash('sha256').update(userId).digest('hex').slice(0, 24));

test('a person keeps at most five waiting photos: storing another deletes the oldest', async () => {
  const tokens: string[] = [];
  for (let index = 0; index < MAX_PENDING_PHOTOS + 2; index += 1) {
    const stored = await store('user-1');
    ageBy(stored.path, (MAX_PENDING_PHOTOS + 2 - index) * 1000);
    tokens.push(stored.token);
  }
  const other = await store('user-2');
  const left = readdirSync(folderOf('user-1')).sort();
  assert.equal(left.length, MAX_PENDING_PHOTOS);
  assert.deepEqual(
    left,
    tokens
      .slice(2)
      .map((token) => `${token}.png`)
      .sort(),
  );
  assert.equal(findPhoto('user-1', tokens[0] ?? ''), null);
  assert.ok(findPhoto('user-1', tokens.at(-1) ?? ''));
  assert.ok(findPhoto('user-2', other.token), 'another person is not touched');
});

test('the newest photo survives the cap even when its time sorts oldest', async () => {
  for (let index = 0; index < MAX_PENDING_PHOTOS; index += 1) {
    ageBy((await store('user-1')).path, -60_000);
  }
  const stored = await store('user-1');
  assert.ok(findPhoto('user-1', stored.token));
  assert.equal(readdirSync(folderOf('user-1')).length, MAX_PENDING_PHOTOS);
});

test('the sweep skips a stray file, a foreign file and a failing entry, and still deletes expired photos', async () => {
  const mine = await store('user-1');
  const part = join(folderOf('user-1'), `${'a'.repeat(32)}.part`);
  const failing = join(folderOf('user-1'), `${'b'.repeat(32)}.png`);
  const foreign = join(folderOf('user-1'), 'notes.txt');
  const strayRoot = join(photos, '.DS_Store');
  const elsewhere = join(photos, 'archive');
  const elsewhereFile = join(elsewhere, `${'c'.repeat(32)}.png`);
  writeFileSync(part, 'x');
  mkdirSync(failing);
  writeFileSync(foreign, 'x');
  writeFileSync(strayRoot, 'x');
  mkdirSync(elsewhere);
  writeFileSync(elsewhereFile, 'x');
  const paths = [mine.path, part, failing, foreign, strayRoot, elsewhereFile];
  for (const path of paths) {
    ageBy(path, PHOTO_TTL_MS + 60_000);
  }
  const late = await store('user-9');
  sweepPhotos();
  assert.equal(existsSync(mine.path), false, 'an expired photo is deleted');
  assert.equal(existsSync(part), false, 'an expired .part is deleted');
  assert.equal(existsSync(late.path), true, 'a fresh photo stays');
  for (const kept of [failing, foreign, strayRoot, elsewhereFile]) {
    assert.equal(existsSync(kept), true, `${kept} is not the store's to delete`);
  }
});

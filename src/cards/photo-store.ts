import { createHash, randomBytes } from 'node:crypto';
import {
  createWriteStream,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AppError } from '../errors.ts';

export const PHOTO_TTL_MS = 60 * 60 * 1000;
export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
/** Photos one person may have waiting; storing another deletes the oldest. */
export const MAX_PENDING_PHOTOS = 5;
const TOKEN_PATTERN = /^[0-9a-f]{32}$/;
const USER_FOLDER_PATTERN = /^[0-9a-f]{24}$/;
/** The store's own file names: a token with a photo extension, or its `.part` while streaming. */
const STORE_FILE_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp|heic|part)$/;
const EXTENSIONS = ['jpg', 'png', 'webp', 'heic'] as const;

export type PhotoKind = (typeof EXTENSIONS)[number];
export const PHOTO_TYPES: Record<PhotoKind, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
};

/** Where waiting photos live: beside the database in the ignored data folder, never in it. */
export function photoDirectory(env: Record<string, string | undefined> = process.env): string {
  if (env.CRM_CARD_PHOTOS_DIR) {
    return env.CRM_CARD_PHOTOS_DIR;
  }
  const database = env.CRM_DB_PATH ?? 'data/crm.db';
  return database === ':memory:' || database === ''
    ? join(tmpdir(), 'crm-card-photos')
    : join(dirname(database), 'card-photos');
}

/** The kind of image from its first bytes; the file name and the browser's type are not trusted. */
export function photoKind(head: Uint8Array): PhotoKind | null {
  const bytes = Buffer.from(head);
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
    return 'jpg';
  }
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png';
  }
  if (
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  const brand = bytes.subarray(8, 12).toString('latin1');
  const isHeif =
    bytes.subarray(4, 8).toString('latin1') === 'ftyp' &&
    /^(heic|heix|hevc|mif1|msf1|heim|heis)$/.test(brand);
  return isHeif ? 'heic' : null;
}

function userDirectory(userId: string, env?: Record<string, string | undefined>): string {
  const hashed = createHash('sha256').update(userId).digest('hex').slice(0, 24);
  return join(photoDirectory(env), hashed);
}

function entriesOf(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

function sweepFile(path: string, now: number): void {
  try {
    const info = lstatSync(path);
    if (info.isFile() && now - info.mtimeMs > PHOTO_TTL_MS) {
      rmSync(path, { force: true });
    }
  } catch {
    // The file went away or cannot be removed; the next sweep tries again.
  }
}

/**
 * Deletes every waiting photo older than the limit, in every person's folder. Only the store's own
 * folders and file names are touched, and an entry that fails never stops the others.
 */
export function sweepPhotos(
  now: number = Date.now(),
  env?: Record<string, string | undefined>,
): void {
  const root = photoDirectory(env);
  for (const folder of entriesOf(root).filter((name) => USER_FOLDER_PATTERN.test(name))) {
    for (const file of entriesOf(join(root, folder)).filter((name) =>
      STORE_FILE_PATTERN.test(name),
    )) {
      sweepFile(join(root, folder, file), now);
    }
  }
}

/** Deletes this person's oldest waiting photos beyond the limit, never the one just stored. */
function trimPending(folder: string, keep: string): void {
  const others = entriesOf(folder)
    .filter((name) => STORE_FILE_PATTERN.test(name) && !name.endsWith('.part'))
    .map((name) => join(folder, name))
    .filter((path) => path !== keep)
    .flatMap((path) => {
      try {
        return [{ path, at: statSync(path).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort((first, second) => first.at - second.at);
  for (const old of others.slice(0, Math.max(0, others.length - (MAX_PENDING_PHOTOS - 1)))) {
    rmSync(old.path, { force: true });
  }
}

export type StoredPhoto = { token: string; kind: PhotoKind; path: string };

/** Streams an uploaded photo to a temporary file for this person; refuses other kinds and big files. */
export async function storePhoto(
  userId: string,
  body: AsyncIterable<Uint8Array>,
  env?: Record<string, string | undefined>,
): Promise<StoredPhoto | null> {
  sweepPhotos(Date.now(), env);
  const folder = userDirectory(userId, env);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const token = randomBytes(16).toString('hex');
  const partial = join(folder, `${token}.part`);
  let written: Written;
  try {
    written = await writeChecked(partial, body);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  if (written.total === 0) {
    rmSync(partial, { force: true });
    return null;
  }
  if (written.kind === null) {
    rmSync(partial, { force: true });
    return failKind();
  }
  const path = join(folder, `${token}.${written.kind}`);
  renameSync(partial, path);
  trimPending(folder, path);
  return { token, kind: written.kind, path };
}

type Written = { total: number; kind: PhotoKind | null };

async function writeChecked(path: string, body: AsyncIterable<Uint8Array>): Promise<Written> {
  const out = createWriteStream(path, { mode: 0o600 });
  const seen: Written = { total: 0, kind: null };
  let head = Buffer.alloc(0);
  try {
    for await (const chunk of body) {
      seen.total += chunk.length;
      if (seen.total > MAX_PHOTO_BYTES) {
        throw new AppError(413, 'Photos over 15 MB cannot be used here.');
      }
      if (seen.kind === null && head.length < 16) {
        head = Buffer.concat([head, chunk]);
        seen.kind = head.length >= 12 ? photoKind(head) : null;
        if (head.length >= 12 && seen.kind === null) {
          failKind();
        }
      }
      if (!out.write(chunk)) {
        await new Promise((resolve) => out.once('drain', resolve));
      }
    }
    await new Promise((resolve, reject) => {
      out.end((error?: Error | null) => (error ? reject(error) : resolve(null)));
    });
  } catch (error) {
    await new Promise((resolve) => {
      out.once('close', resolve);
      out.destroy();
    });
    throw error;
  }
  return seen;
}

function failKind(): never {
  throw new AppError(400, 'Use a JPEG, PNG, HEIC or WebP photo.');
}

/** The waiting photo for this person and token, or null when it is gone, expired or not theirs. */
export function findPhoto(
  userId: string,
  token: string,
  env?: Record<string, string | undefined>,
  now: number = Date.now(),
): StoredPhoto | null {
  if (!TOKEN_PATTERN.test(token)) {
    return null;
  }
  const folder = userDirectory(userId, env);
  for (const kind of EXTENSIONS) {
    const path = join(folder, `${token}.${kind}`);
    try {
      if (now - statSync(path).mtimeMs > PHOTO_TTL_MS) {
        rmSync(path, { force: true });
        return null;
      }
      return { token, kind, path };
    } catch {
      continue;
    }
  }
  return null;
}

export function discardPhoto(photo: StoredPhoto | null): void {
  if (photo) {
    rmSync(photo.path, { force: true });
  }
}

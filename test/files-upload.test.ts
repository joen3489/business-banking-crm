import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MultipartReader, boundaryOf } from '../src/http/multipart.ts';
import { filesClient } from '../src/microsoft/files.ts';
import type { DriveItem } from '../src/microsoft/files.ts';
import {
  CHUNK_BYTES,
  MAX_UPLOAD_BYTES,
  TOO_LARGE_MESSAGE,
  safeName,
  uploadFile,
} from '../src/microsoft/files-write.ts';

const FOLDER: DriveItem = {
  driveId: 'd',
  id: 'f',
  parentId: null,
  name: 'Folder',
  isFolder: true,
  size: 0,
  modifiedAt: '',
  modifiedBy: '',
  webUrl: 'https://example.sharepoint.com/f',
};

type Seen = { url: string; method: string; range: string | null; bytes: number; produced: number };

function recorder(progress: { produced: number }) {
  const seen: Seen[] = [];
  const fetcher = ((url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const bytes = (init?.body as Uint8Array | undefined)?.byteLength ?? 0;
    seen.push({
      url,
      method: init?.method ?? 'GET',
      range: headers.get('content-range'),
      bytes,
      produced: progress.produced,
    });
    if (url.endsWith('createUploadSession')) {
      return Promise.resolve(Response.json({ uploadUrl: 'https://upload.example.test/s/1' }));
    }
    return Promise.resolve(Response.json({}, { status: url.includes('upload.') ? 202 : 201 }));
  }) as typeof fetch;
  return { seen, client: filesClient(fetcher, 'token') };
}

async function* megabytes(count: number, progress: { produced: number }) {
  for (let index = 0; index < count; index += 1) {
    progress.produced += 1;
    yield new Uint8Array(1024 * 1024);
  }
}

test('a large upload is sent in 5 MiB pieces while it is still being read', async () => {
  const progress = { produced: 0 };
  const { seen, client } = recorder(progress);
  const size = 12 * 1024 * 1024;
  await uploadFile(client, FOLDER, 'Big.pdf', size, megabytes(12, progress));
  const puts = seen.filter((call) => call.url.startsWith('https://upload.'));
  assert.deepEqual(
    puts.map((call) => call.range),
    [
      `bytes 0-${CHUNK_BYTES - 1}/${size}`,
      `bytes ${CHUNK_BYTES}-${2 * CHUNK_BYTES - 1}/${size}`,
      `bytes ${2 * CHUNK_BYTES}-${size - 1}/${size}`,
    ],
  );
  assert.ok((puts[0]?.produced ?? 99) <= 6);
  assert.ok((puts[1]?.produced ?? 99) <= 11);
  assert.ok(puts.every((call) => call.bytes <= CHUNK_BYTES));
});

test('a small upload is one PUT, and a short stream is refused', async () => {
  const progress = { produced: 0 };
  const { seen, client } = recorder(progress);
  await uploadFile(client, FOLDER, 'a:b.txt', 1024 * 1024, megabytes(1, progress));
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.method, 'PUT');
  assert.match(seen[0]?.url ?? '', /a%20b\.txt:\/content/);
  await assert.rejects(
    uploadFile(client, FOLDER, 'c.txt', 2 * 1024 * 1024, megabytes(1, progress)),
  );
});

test('files over 100 MB are refused in plain words before anything is sent', async () => {
  const progress = { produced: 0 };
  const { seen, client } = recorder(progress);
  await assert.rejects(
    uploadFile(client, FOLDER, 'huge.bin', MAX_UPLOAD_BYTES + 1, megabytes(1, progress)),
    { message: TOO_LARGE_MESSAGE },
  );
  assert.equal(seen.length, 0);
  assert.throws(() => safeName(' ?? '), /name/);
});

test('the multipart reader streams a file part split anywhere', async () => {
  const boundary = 'xyz123';
  const payload = Buffer.from('line one\r\n--xyz12 not a boundary\r\nend');
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="_csrf"\r\n\r\ntok\r\n`),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\n`,
    ),
    payload,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  for (const step of [1, 7, 64, body.length]) {
    async function* pieces() {
      for (let at = 0; at < body.length; at += step) {
        yield body.subarray(at, at + step);
      }
    }
    const reader = new MultipartReader(pieces(), boundary);
    const first = await reader.next();
    assert.equal(first?.name, '_csrf');
    assert.equal(await reader.text(first as never), 'tok');
    const file = await reader.next();
    assert.equal(file?.fileName, 'a.txt');
    const got: Buffer[] = [];
    for await (const chunk of file?.body ?? []) {
      got.push(Buffer.from(chunk));
    }
    assert.deepEqual(Buffer.concat(got), payload);
    assert.equal((file?.bodyOffset ?? 0) + payload.length + reader.trailerBytes, body.length);
    assert.equal(await reader.next(), null);
  }
  assert.equal(boundaryOf('multipart/form-data; boundary="abc"'), 'abc');
  assert.equal(boundaryOf('text/plain'), null);
});

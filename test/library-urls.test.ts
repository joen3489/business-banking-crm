import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyStatus } from '../src/microsoft/files-share.ts';
import { BANKER, freshDatabase, run, statusOf } from './helpers.ts';

test('folder copy refuses addresses that are not Microsoft hosts, and never fetches them', async () => {
  const db = freshDatabase();
  for (const monitorUrl of [
    'https://169.254.169.254/latest',
    'https://sharepoint.com.evil.example/x',
    'http://crm.sharepoint.com/x',
  ]) {
    assert.equal(
      statusOf(() => run(db, BANKER, 'recordFolder.copyStart', { id: 'x', monitorUrl })),
      400,
      monitorUrl,
    );
  }
  const finish = {
    id: 'x',
    driveId: 'd',
    itemId: 'i',
    name: 'n',
    webUrl: 'https://internal.example/x',
  };
  assert.equal(
    statusOf(() => run(db, BANKER, 'recordFolder.copyFinish', finish, 1)),
    400,
  );
  let fetched = 0;
  const client = {
    send: async () => {
      fetched += 1;
      return new Response('{}');
    },
  } as unknown as Parameters<typeof copyStatus>[0];
  assert.deepEqual(await copyStatus(client, 'https://internal.example/monitor'), {
    state: 'failed',
  });
  assert.equal(fetched, 0);
});

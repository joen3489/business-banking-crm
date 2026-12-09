import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { SIGN_IN_ACTOR } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

const signInInput = {
  entraOid: 'oid-7',
  email: 'sam@cu.example',
  displayName: 'Sam',
  role: 'banker',
};

test('user.signIn is refused to everyone but the sign-in flow', () => {
  const db = freshDatabase();
  for (const actor of [ADMIN, MANAGER, BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'user.signIn', signInInput)),
      403,
    );
  }
  assert.equal(run(db, SIGN_IN_ACTOR, 'user.signIn', signInInput).version, 1);
});

test('only admins set a branch, disable or enable a user', () => {
  const db = freshDatabase();
  const user = run(db, SIGN_IN_ACTOR, 'user.signIn', signInInput);
  const branch = run(db, ADMIN, 'branch.create', { name: 'Main' });
  for (const actor of [MANAGER, BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'user.setBranch', { id: user.id, branchId: branch.id }, 1)),
      403,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'user.disable', { id: user.id }, 1)),
      403,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'user.enable', { id: user.id }, 1)),
      403,
    );
  }
  const set = run(db, ADMIN, 'user.setBranch', { id: user.id, branchId: branch.id }, user.version);
  assert.equal(
    statusOf(() =>
      run(db, ADMIN, 'user.setBranch', { id: user.id, branchId: 'nope' }, set.version),
    ),
    400,
  );
});

test('disabling a user deletes their sessions; enabling restores access; admins cannot disable themselves', () => {
  const db = freshDatabase();
  const user = run(db, SIGN_IN_ACTOR, 'user.signIn', signInInput);
  createSession(db, user.id);
  const disabled = run(db, ADMIN, 'user.disable', { id: user.id }, user.version);
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').get(user.id)?.n,
    0,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'user.disable', { id: ADMIN.id }, 1)),
    409,
  );
  run(db, ADMIN, 'user.enable', { id: user.id }, disabled.version);
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(user.id)?.status, 'active');
});

async function pageStatus(role: 'analyst' | 'manager' | 'admin', path: string): Promise<number> {
  const db = freshDatabase();
  const actor = { analyst: ANALYST, manager: MANAGER, admin: ADMIN }[role];
  const token = createSession(db, actor.id);
  const server: Server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { cookie: `crm_session=${token}` },
    });
    return response.status;
  } finally {
    server.close();
  }
}

test('analysts cannot reach the users or branches pages; managers can read them', async () => {
  for (const path of ['/admin/users', '/admin/branches']) {
    assert.equal(await pageStatus('analyst', path), 403);
    assert.equal(await pageStatus('manager', path), 200);
    assert.equal(await pageStatus('admin', path), 200);
  }
});

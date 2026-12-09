import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { commandRegistry, runCommand } from '../src/commands/index.ts';
import { defineCommand, execute, runNested } from '../src/commands/gateway.ts';
import { AppError } from '../src/errors.ts';
import { ADMIN, ANALYST, count, freshDatabase } from './helpers.ts';

const create = (key: string, displayName = 'Ada') => ({
  command: 'branch.create',
  idempotencyKey: key,
  input: { name: displayName },
});

function statusOf(run: () => unknown): number {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) {
      return error.status;
    }
    throw error;
  }
  return 0;
}

test('create writes the record, an audit row and a receipt', () => {
  const db = freshDatabase();
  const result = runCommand(db, ADMIN, create('k1')) as { id: string; version: number };
  assert.equal(result.version, 1);
  assert.equal(count(db, 'branches'), 1);
  assert.equal(count(db, 'receipts'), 1);
  const audit = db.prepare('SELECT * FROM audit_log').get() as Record<string, string>;
  assert.equal(audit.actor_id, ADMIN.id);
  assert.equal(audit.command, 'branch.create');
  assert.equal(audit.record_id, result.id);
  assert.equal(audit.before_json, null);
  assert.equal(JSON.parse(audit.after_json ?? '{}').name, 'Ada');
});

test('same key and same request replays the stored result without a second write', () => {
  const db = freshDatabase();
  const first = runCommand(db, ADMIN, create('k1'));
  const second = runCommand(db, ADMIN, create('k1'));
  assert.deepEqual(second, first);
  assert.equal(count(db, 'branches'), 1);
  assert.equal(count(db, 'audit_log'), 1);
});

test('same key with a different request is 409', () => {
  const db = freshDatabase();
  runCommand(db, ADMIN, create('k1', 'Ada'));
  assert.equal(
    statusOf(() => runCommand(db, ADMIN, create('k1', 'Grace'))),
    409,
  );
  assert.equal(count(db, 'branches'), 1);
});

test('invalid input is 400 and unknown commands are 400', () => {
  const db = freshDatabase();
  assert.equal(
    statusOf(() => runCommand(db, ADMIN, create('k1', '  '))),
    400,
  );
  const unknown = { command: 'nope', idempotencyKey: 'k2', input: {} };
  assert.equal(
    statusOf(() => runCommand(db, ADMIN, unknown)),
    400,
  );
  assert.equal(
    statusOf(() => runCommand(db, ADMIN, { ...create('', 'x') })),
    400,
  );
  assert.equal(count(db, 'receipts'), 0);
});

test('a role outside the allowed list is 403', () => {
  const db = freshDatabase();
  assert.equal(
    statusOf(() => runCommand(db, ANALYST, create('k1'))),
    403,
  );
  assert.equal(count(db, 'branches'), 0);
});

test('rename bumps the version and records before and after', () => {
  const db = freshDatabase();
  const { id } = runCommand(db, ADMIN, create('k1')) as { id: string };
  const renamed = runCommand(db, ADMIN, {
    command: 'branch.rename',
    idempotencyKey: 'k2',
    input: { id, name: 'Grace' },
    expectedVersion: 1,
  });
  assert.deepEqual(renamed, { id, version: 2 });
  const audit = db.prepare('SELECT * FROM audit_log ORDER BY id DESC').get() as Record<
    string,
    string
  >;
  assert.equal(JSON.parse(audit.before_json ?? '{}').name, 'Ada');
  assert.equal(JSON.parse(audit.after_json ?? '{}').name, 'Grace');
});

test('a stale expectedVersion is 409 and a missing one is 400', () => {
  const db = freshDatabase();
  const { id } = runCommand(db, ADMIN, create('k1')) as { id: string };
  const rename = (key: string, expectedVersion?: number) => ({
    command: 'branch.rename',
    idempotencyKey: key,
    input: { id, name: 'Grace' },
    expectedVersion,
  });
  assert.equal(
    statusOf(() => runCommand(db, ADMIN, rename('k2', 5))),
    409,
  );
  assert.equal(
    statusOf(() => runCommand(db, ADMIN, rename('k3'))),
    400,
  );
  assert.equal(count(db, 'audit_log'), 1);
});

test('a failing handler rolls back its writes, audit row and receipt', () => {
  const db = freshDatabase();
  const registry = {
    ...commandRegistry,
    'branch.explode': defineCommand({
      schema: z.object({}),
      roles: ['admin'],
      handler: ({ db: inner, now }) => {
        inner
          .prepare(
            "INSERT INTO branches (id, name, version, created_at, updated_at) VALUES ('p', 'x', 1, ?, ?)",
          )
          .run(now, now);
        throw new Error('boom');
      },
    }),
  };
  const request = { command: 'branch.explode', idempotencyKey: 'k1', input: {} };
  assert.throws(() => execute(db, ADMIN, request, registry), /boom/);
  assert.equal(count(db, 'branches'), 0);
  assert.equal(count(db, 'audit_log'), 0);
  assert.equal(count(db, 'receipts'), 0);
});

test('two actors using the same key get independent results', () => {
  const db = freshDatabase();
  const other = { ...ADMIN, id: 'other-admin' };
  const first = runCommand(db, ADMIN, create('shared', 'Ada')) as { id: string };
  const second = runCommand(db, other, create('shared', 'Grace')) as { id: string };
  assert.notEqual(first.id, second.id);
  assert.equal(count(db, 'branches'), 2);
  assert.deepEqual(runCommand(db, other, create('shared', 'Grace')), second);
  assert.deepEqual(runCommand(db, ADMIN, create('shared', 'Ada')), first);
});

test('a malformed envelope is 400 and touches nothing', () => {
  const db = freshDatabase();
  const bad: unknown[] = [
    {},
    null,
    [],
    'x',
    { command: 'branch.create', idempotencyKey: 7, input: {} },
    { command: 'branch.create', idempotencyKey: 'x'.repeat(201), input: {} },
    { ...create('k1'), expectedVersion: '1' },
    { ...create('k1'), expectedVersion: 0 },
    { ...create('k1'), expectedVersion: 1.5 },
  ];
  for (const request of bad) {
    assert.equal(
      statusOf(() => runCommand(db, ADMIN, request)),
      400,
      JSON.stringify(request),
    );
  }
  assert.equal(count(db, 'receipts'), 0);
});

test('expectedVersion on a command without currentVersion is 400', () => {
  const db = freshDatabase();
  assert.equal(
    statusOf(() => runCommand(db, ADMIN, { ...create('k1'), expectedVersion: 1 })),
    400,
  );
  assert.equal(count(db, 'branches'), 0);
});

test('validation messages name the field in plain English', () => {
  const db = freshDatabase();
  try {
    runCommand(db, ADMIN, create('k1', ' '));
    assert.fail('expected an error');
  } catch (error) {
    assert.match((error as Error).message, /^Name is required\.$/);
  }
});

test('related audit rows are written with the command and roll back with it', () => {
  const db = freshDatabase();
  const make = (fail: boolean) =>
    defineCommand({
      schema: z.object({}),
      roles: ['admin'],
      handler: () => {
        if (fail) {
          throw new AppError(400, 'nope');
        }
        const side = { recordType: 'thing', recordId: 't1', before: null, after: { a: 1 } };
        return {
          recordType: 'main',
          recordId: 'm1',
          before: null,
          after: null,
          result: {},
          related: [side],
        };
      },
    });
  const request = (key: string) => ({ command: 'x', idempotencyKey: key, input: {} });
  assert.equal(
    statusOf(() => execute(db, ADMIN, request('f'), { x: make(true) })),
    400,
  );
  assert.equal(count(db, 'audit_log'), 0);
  execute(db, ADMIN, request('ok'), { x: make(false) });
  const rows = db.prepare('SELECT record_type FROM audit_log ORDER BY id').all();
  assert.deepEqual(
    rows.map((row) => row.record_type),
    ['main', 'thing'],
  );
});

test('runNested validates, checks role and version, and writes no receipt or audit row', () => {
  const db = freshDatabase();
  const now = new Date().toISOString();
  const nested = (actor: typeof ADMIN, command: string, input: unknown, version?: number) =>
    runNested(db, actor, command, commandRegistry, input, version, now);
  const input = { name: 'Ada' };
  assert.equal(
    statusOf(() => nested(ADMIN, 'branch.create', { name: ' ' })),
    400,
  );
  assert.equal(
    statusOf(() => nested(ANALYST, 'branch.create', input)),
    403,
  );
  const id = (nested(ADMIN, 'branch.create', input).result as { id: string }).id;
  assert.equal(
    statusOf(() => nested(ADMIN, 'branch.rename', { id, name: 'Grace' }, 5)),
    409,
  );
  assert.equal(count(db, 'branches'), 1);
  assert.equal(count(db, 'receipts'), 0);
  assert.equal(count(db, 'audit_log'), 0);
});

test('the role check comes first: no input, version or receipt detail leaks to the wrong role', () => {
  const db = freshDatabase();
  const { id } = runCommand(db, ADMIN, create('k1')) as { id: string };
  const rename = (key: string, input: unknown, expectedVersion?: number) => ({
    command: 'branch.rename',
    idempotencyKey: key,
    input,
    expectedVersion,
  });
  assert.equal(
    statusOf(() => runCommand(db, ANALYST, rename('a', { nonsense: true }))),
    403,
  );
  assert.equal(
    statusOf(() => runCommand(db, ANALYST, rename('b', { id, name: 'X' }, 99))),
    403,
  );
  assert.equal(
    statusOf(() => runCommand(db, ANALYST, rename('c', { id, name: 'X' }, 1))),
    403,
  );
  const replayed = { ...create('k1') };
  assert.equal(
    statusOf(() => runCommand(db, ANALYST, replayed)),
    403,
  );
  assert.equal(
    statusOf(() => runCommand(db, ADMIN, rename('d', { nonsense: true }))),
    400,
  );
});

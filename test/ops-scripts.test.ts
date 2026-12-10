import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const DEPLOY = join(import.meta.dirname, '..', 'deploy');

/** A folder with stand-in `curl`, `logger` and `litestream` commands that record what they got. */
function fakeTools(curlBody: string, curlExit: number): { dir: string; env: NodeJS.ProcessEnv } {
  const dir = mkdtempSync(join(tmpdir(), 'crm-ops-'));
  const script = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  script('curl', `printf '%s' '${curlBody}'\nexit ${curlExit}`);
  script('logger', `echo "$@" >> "${dir}/log"`);
  script('litestream', `echo "$@" >> "${dir}/litestream.args"`);
  const env = {
    PATH: `${dir}:${process.env.PATH}`,
    CRM_HEALTH_STATE_DIR: dir,
    CRM_HEALTH_ALERT_COMMAND: `echo "$CRM_HEALTH_MESSAGE" >> "${dir}/alerts"`,
  };
  return { dir, env };
}

function check(env: NodeJS.ProcessEnv): number {
  return spawnSync('sh', [join(DEPLOY, 'health-check.sh')], { env, stdio: 'ignore' }).status ?? -1;
}

test('the health check stays quiet while healthy', () => {
  const { dir, env } = fakeTools('{"ok":true,"db":true}', 0);
  assert.equal(check(env), 0);
  assert.equal(existsSync(join(dir, 'alerts')), false);
});

test('the health check alerts once after three failures in a row, and again on recovery', () => {
  const failing = fakeTools('{"ok":false}', 22);
  assert.equal(check(failing.env), 1);
  assert.equal(check(failing.env), 1);
  assert.equal(existsSync(join(failing.dir, 'alerts')), false);
  assert.equal(check(failing.env), 1);
  assert.equal(check(failing.env), 1);
  const alerts = readFileSync(join(failing.dir, 'alerts'), 'utf8').trim().split('\n');
  assert.equal(alerts.length, 1);
  assert.match(alerts[0] ?? '', /failed 3 times in a row/);

  const healthy = fakeTools('{"ok":true}', 0);
  writeFileSync(join(healthy.dir, 'crm-health.failures'), '4\n');
  assert.equal(check(healthy.env), 0);
  assert.match(readFileSync(join(healthy.dir, 'alerts'), 'utf8'), /healthy again/);
});

test('a reply that says ok:false fails even when curl succeeds', () => {
  const { env } = fakeTools('{"ok":false}', 0);
  assert.equal(check(env), 1);
});

test('the sidecar restores only when the database is missing and the replica has a backup', () => {
  const { dir, env } = fakeTools('', 0);
  const db = join(dir, 'workspace.db');
  execFileSync('sh', [join(DEPLOY, 'litestream-sidecar.sh'), 'restore'], {
    env: { ...env, LITESTREAM_DB: db, LITESTREAM_CONFIG: '/etc/x.yml', CRM_RUN_AS: 'root' },
  });
  const called = readFileSync(join(dir, 'litestream.args'), 'utf8');
  assert.match(called, /restore -config \/etc\/x\.yml -if-db-not-exists -if-replica-exists /);
  assert.equal(spawnSync('sh', [join(DEPLOY, 'litestream-sidecar.sh')]).status, 2);
});

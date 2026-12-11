import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fingerprintOf,
  fingerprintSecretRequired,
  loadFingerprintSecret,
  useFingerprintSecret,
} from '../src/domain/fingerprint.ts';

const LONG = 'k'.repeat(40);

test('a key cannot be hashed before the server has chosen its secret', () => {
  assert.throws(() => fingerprintOf('tax_id', '821040000'), /secret/);
});

test('a real secret is required in production, with Entra, on a public address, or with a real Tableau', () => {
  const local = { mode: 'local', remoteOrigin: false, tableauOn: false };
  assert.equal(fingerprintSecretRequired({}, local), false);
  assert.equal(fingerprintSecretRequired({ NODE_ENV: 'production' }, local), true);
  assert.equal(fingerprintSecretRequired({}, { ...local, mode: 'entra' }), true);
  assert.equal(fingerprintSecretRequired({}, { ...local, remoteOrigin: true }), true);
  assert.equal(fingerprintSecretRequired({}, { ...local, tableauOn: true }), true);
});

test('demo mode keeps the development secret even with production settings', () => {
  const demo = { mode: 'demo', remoteOrigin: false, tableauOn: false };
  assert.equal(fingerprintSecretRequired({ NODE_ENV: 'production' }, demo), false);
});

test('a required secret must be set and at least 32 characters; unset and optional uses the development one', () => {
  assert.throws(() => loadFingerprintSecret({}, true), /CRM_FINGERPRINT_SECRET/);
  assert.throws(() => loadFingerprintSecret({ CRM_FINGERPRINT_SECRET: 'short' }, true), /32/);
  assert.throws(() => loadFingerprintSecret({ CRM_FINGERPRINT_SECRET: 'short' }, false), /32/);
  assert.equal(loadFingerprintSecret({ CRM_FINGERPRINT_SECRET: LONG }, true), LONG);
  assert.notEqual(loadFingerprintSecret({}, false), LONG);
});

test('the chosen secret keys the hash', () => {
  useFingerprintSecret(LONG);
  const first = fingerprintOf('tax_id', '821040000');
  useFingerprintSecret('z'.repeat(40));
  const second = fingerprintOf('tax_id', '821040000');
  assert.ok(first && second);
  assert.notEqual(first.value, second.value);
  assert.equal(first.last4, '0000');
});

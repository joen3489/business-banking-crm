import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyIdToken } from '../src/auth/id-token.ts';
import { createKeyCache } from '../src/auth/jwks.ts';
import { roleFromClaims } from '../src/auth/entra.ts';
import { CLIENT_ID, FakeIdp, TENANT_ID, goodClaims, makeJwt, makeSigner } from './fake-idp.ts';
import type { Claims } from './fake-idp.ts';

const NONCE = 'nonce-1';
const expected = { tenantId: TENANT_ID, clientId: CLIENT_ID, nonce: NONCE };

function setup() {
  const idp = new FakeIdp();
  const keys = createKeyCache(TENANT_ID, idp.fetch);
  return { idp, keys };
}

async function reason(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

test('a good token verifies and yields lowercased email, name and roles', async () => {
  const { idp, keys } = setup();
  const token = makeJwt(idp.signer, goodClaims(NONCE));
  const claims = await verifyIdToken(token, keys, expected);
  assert.equal(claims.email, 'pat.banker@cu.example');
  assert.equal(claims.name, 'Pat Banker');
  assert.deepEqual(claims.roles, ['CRM.Banker']);
});

const BAD_CLAIMS: Array<[string, Claims, string]> = [
  ['wrong issuer', { iss: 'https://login.microsoftonline.com/other/v2.0' }, 'bad_issuer'],
  ['wrong audience', { aud: 'someone-else' }, 'bad_audience'],
  ['wrong tenant', { tid: '33333333-3333-4333-8333-333333333333' }, 'bad_tenant'],
  ['expired', { exp: Math.floor(Date.now() / 1000) - 3600 }, 'expired'],
  ['not yet valid', { nbf: Math.floor(Date.now() / 1000) + 3600 }, 'not_yet_valid'],
  ['nonce mismatch', { nonce: 'another' }, 'bad_nonce'],
  ['no oid', { oid: undefined }, 'no_oid'],
];

for (const [name, overrides, code] of BAD_CLAIMS) {
  test(`a token with ${name} is refused`, async () => {
    const { idp, keys } = setup();
    const token = makeJwt(idp.signer, goodClaims(NONCE, overrides));
    assert.equal(await reason(verifyIdToken(token, keys, expected)), code);
  });
}

test('five minutes of clock skew is tolerated, more is not', async () => {
  const { idp, keys } = setup();
  const now = Math.floor(Date.now() / 1000);
  const recent = makeJwt(idp.signer, goodClaims(NONCE, { exp: now - 240 }));
  await verifyIdToken(recent, keys, expected);
  const old = makeJwt(idp.signer, goodClaims(NONCE, { exp: now - 400 }));
  assert.equal(await reason(verifyIdToken(old, keys, expected)), 'expired');
});

test('a token signed by another key is refused', async () => {
  const { idp, keys } = setup();
  const forger = makeSigner(idp.signer.kid);
  const token = makeJwt(forger, goodClaims(NONCE));
  assert.equal(await reason(verifyIdToken(token, keys, expected)), 'bad_signature');
});

test('alg none and HS256 tokens are refused', async () => {
  const { idp, keys } = setup();
  for (const alg of ['none', 'HS256']) {
    const token = makeJwt(idp.signer, goodClaims(NONCE), { alg });
    assert.equal(await reason(verifyIdToken(token, keys, expected)), 'bad_alg');
  }
});

test('an unknown kid refetches the keys once, then verifies', async () => {
  const { idp, keys } = setup();
  await verifyIdToken(makeJwt(idp.signer, goodClaims(NONCE)), keys, expected);
  assert.equal(idp.keysFetched, 1);
  idp.signer = makeSigner('key-2');
  await verifyIdToken(makeJwt(idp.signer, goodClaims(NONCE)), keys, expected);
  assert.equal(idp.keysFetched, 2);
});

test('an unknown kid cannot force a refetch more than once in five minutes', async () => {
  const { idp, keys } = setup();
  const stranger = makeSigner('key-unknown');
  const token = makeJwt(stranger, goodClaims(NONCE));
  assert.equal(await reason(verifyIdToken(token, keys, expected)), 'unknown_kid');
  const fetchedAfterFirst = idp.keysFetched;
  assert.equal(await reason(verifyIdToken(token, keys, expected)), 'unknown_kid');
  assert.equal(idp.keysFetched, fetchedAfterFirst);
});

test('keys are cached for a day', async () => {
  const idp = new FakeIdp();
  let clock = 1_000_000;
  const keys = createKeyCache(TENANT_ID, idp.fetch, () => clock);
  const token = makeJwt(idp.signer, goodClaims(NONCE));
  await verifyIdToken(token, keys, expected);
  clock += 23 * 3600 * 1000;
  await verifyIdToken(token, keys, expected);
  assert.equal(idp.keysFetched, 1);
  clock += 2 * 3600 * 1000;
  await verifyIdToken(token, keys, expected);
  assert.equal(idp.keysFetched, 2);
});

test('the highest CRM app role wins and other roles are ignored', () => {
  assert.equal(roleFromClaims(['CRM.Analyst', 'CRM.Manager']), 'manager');
  assert.equal(roleFromClaims(['CRM.Banker', 'CRM.Admin', 'CRM.Analyst']), 'admin');
  assert.equal(roleFromClaims(['CRM.Analyst']), 'analyst');
  assert.equal(roleFromClaims(['CRM.Banker']), 'banker');
  assert.equal(roleFromClaims(['Other.Role', 'crm.admin']), null);
  assert.equal(roleFromClaims([]), null);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signConcept } from '../src/intake/concept-signature.ts';
import { count, freshDatabase } from './helpers.ts';
import { PREVIOUS, basePayload, dealByCase, postIntake, startApp } from './concept-harness.ts';

test('a correctly signed post is accepted; a wrong signature or secret is 401', async () => {
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    assert.equal((await postIntake(app, basePayload())).status, 200);
    const wrong = await postIntake(app, basePayload({ caseId: 'case-2' }), {
      secret: 'x'.repeat(40),
    });
    assert.equal(wrong.status, 401);
    const forged = await postIntake(app, basePayload({ caseId: 'case-3' }), {
      signature: `v1=${'0'.repeat(64)}`,
    });
    assert.equal(forged.status, 401);
    const unsigned = await postIntake(app, basePayload({ caseId: 'case-4' }), { signature: '' });
    assert.equal(unsigned.status, 401);
    assert.equal(count(db, 'deals'), 1);
  } finally {
    app.close();
  }
});

test('the signature covers the timestamp: a stale or future timestamp is 401', async () => {
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    const now = Math.floor(Date.now() / 1000);
    assert.equal((await postIntake(app, basePayload(), { timestamp: now - 400 })).status, 401);
    assert.equal((await postIntake(app, basePayload(), { timestamp: now + 400 })).status, 401);
    assert.equal((await postIntake(app, basePayload(), { timestamp: now - 100 })).status, 200);
    const body = JSON.stringify(basePayload({ caseId: 'case-9' }));
    const signedForAnotherTime = signConcept(PREVIOUS, String(now), body);
    const moved = await postIntake(app, body, {
      signature: signedForAnotherTime,
      timestamp: now - 1,
    });
    assert.equal(moved.status, 401);
  } finally {
    app.close();
  }
});

test('the previous secret is accepted during rotation', async () => {
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    assert.equal((await postIntake(app, basePayload(), { secret: PREVIOUS })).status, 200);
  } finally {
    app.close();
  }
});

test('an oversize body is 413 and nothing is written', async () => {
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    const big = basePayload({ summary: 'x'.repeat(300 * 1024) });
    const response = await postIntake(app, big).catch(() => ({ status: 413 }));
    assert.equal(response.status, 413);
    assert.equal(count(db, 'deals'), 0);
  } finally {
    app.close();
  }
});

test('missing or too-short secret configuration answers 503', async () => {
  const none = await startApp(freshDatabase(), null);
  const short = await startApp(freshDatabase(), { secret: 'short', origin: 'https://c.example' });
  try {
    assert.equal((await postIntake(none, basePayload())).status, 503);
    assert.equal((await postIntake(short, basePayload(), { secret: 'short' })).status, 503);
  } finally {
    none.close();
    short.close();
  }
});

test('bad JSON and schema violations are 400', async () => {
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    assert.equal((await postIntake(app, '{not json')).status, 400);
    const cases: Record<string, unknown>[] = [
      { schemaVersion: 2 },
      { extra: 'field' },
      { roomPath: 'https://evil.example/room' },
      { memoPath: '//evil.example/memo' },
      { roomPath: 'room/abc' },
      { contact: { firstName: 'Pat', email: 'not-an-email' } },
      { outcome: { status: 'dead' } },
      { outcome: { status: 'dead', reason: 'declined_credit' } },
      { summary: 'bad\u0000text' },
    ];
    for (const overrides of cases) {
      const response = await postIntake(app, basePayload(overrides));
      assert.equal(response.status, 400, JSON.stringify(overrides));
    }
    assert.equal(count(db, 'deals'), 0);
  } finally {
    app.close();
  }
});

test('the intake needs no session, Origin or CSRF token', async () => {
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    assert.equal((await postIntake(app, basePayload())).status, 200);
    assert.equal(dealByCase(db)['origin'], 'concept');
  } finally {
    app.close();
  }
});

test('loadConceptConfig needs long secrets and an https origin', async () => {
  const { loadConceptConfig } = await import('../src/intake/concept-signature.ts');
  const secret = 's'.repeat(32);
  assert.equal(loadConceptConfig({}), null);
  assert.throws(() =>
    loadConceptConfig({ CRM_CONCEPT_SECRET: 'short', CRM_CONCEPT_ORIGIN: 'https://c.example' }),
  );
  assert.throws(() =>
    loadConceptConfig({ CRM_CONCEPT_SECRET: secret, CRM_CONCEPT_ORIGIN: 'http://c.example' }),
  );
  assert.throws(() => loadConceptConfig({ CRM_CONCEPT_SECRET: secret }));
  const config = loadConceptConfig({
    CRM_CONCEPT_SECRET: secret,
    CRM_CONCEPT_ORIGIN: 'https://c.example/path',
  });
  assert.equal(config?.origin, 'https://c.example');
});

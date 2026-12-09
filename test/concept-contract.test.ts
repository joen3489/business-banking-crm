import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { freshDatabase } from './helpers.ts';
import { dealByCase, postIntake, startApp } from './concept-harness.ts';

/** Payloads produced by the concept app's own `intakePayload` (repository root, crmIntake.ts). */
const senderPayloads = JSON.parse(
  readFileSync(new URL('./fixtures/concept/sender-payloads.json', import.meta.url), 'utf8'),
) as Record<string, unknown>[];

test('payloads from the concept sender pass the strict schema and become deals', async () => {
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    for (const payload of senderPayloads) {
      const response = await postIntake(app, payload);
      assert.equal(response.status, 200, JSON.stringify(response.json));
      const deal = dealByCase(db, String(payload.caseId));
      assert.equal(deal.origin, 'concept');
    }
  } finally {
    app.close();
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { freshDatabase } from './helpers.ts';
import type { DatabaseSync } from 'node:sqlite';
import { dealByCase, postIntake, startApp } from './concept-harness.ts';

/** Payloads produced by the concept app's own `intakePayload` (repository root, crmIntake.ts). */
const senderPayloads = JSON.parse(
  readFileSync(new URL('./fixtures/concept/sender-payloads.json', import.meta.url), 'utf8'),
) as Record<string, unknown>[];

function pipelineAndStage(db: DatabaseSync, caseId: string): string[] {
  const row = db
    .prepare(
      `SELECT p.key AS pipeline, s.key AS stage, d.product, d.status FROM deals d
       JOIN pipelines p ON p.id = d.pipeline_id JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.concept_case_id = ?`,
    )
    .get(caseId) as { pipeline: string; stage: string; product: string; status: string };
  return [row.pipeline, row.stage, row.product, row.status];
}

const EXPECTED: Record<string, string[]> = {
  // Equipment loans live in Commercial lending, so an SBA case keeps the track's default product.
  bb_sba: ['sba', 'lead', 'sba_7a', 'open'],
  bb_fin: ['commercial', 'lead', 'equipment', 'open'],
  bb_dep: ['deposits', 'discovery', 'deposits', 'open'],
  bb_dead: ['commercial', 'lost', 'term_loan', 'lost'],
};

test('payloads from the concept sender pass the strict schema and land in the right pipeline', async () => {
  assert.deepEqual(
    senderPayloads.map((payload) => payload.caseId).sort(),
    Object.keys(EXPECTED).sort(),
  );
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    for (const payload of senderPayloads) {
      const response = await postIntake(app, payload);
      assert.equal(response.status, 200, JSON.stringify(response.json));
      const deal = dealByCase(db, String(payload.caseId));
      assert.equal(deal.origin, 'concept');
      assert.deepEqual(
        pipelineAndStage(db, String(payload.caseId)),
        EXPECTED[String(payload.caseId)],
      );
    }
    const entity = db
      .prepare("SELECT entity_type FROM companies WHERE legal_name = 'Oven Co'")
      .get() as { entity_type: string };
    assert.equal(entity.entity_type, 's_corp');
  } finally {
    app.close();
  }
});

import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const NOW = '2026-12-09T00:00:00.000Z';

export function addCompany(db: DatabaseSync, name: string, ownerId: string | null = null): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO companies (id, legal_name, name_normalized, owner_id, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'test', ?, ?)`,
  ).run(id, name, name.toLowerCase(), ownerId, NOW, NOW);
  return id;
}

export function addContact(db: DatabaseSync, name: string): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO contacts (id, display_name, name_normalized, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'test', ?, ?)`,
  ).run(id, name, name.toLowerCase(), NOW, NOW);
  return id;
}

/** A deal on the commercial pipeline: won (with a closed amount) or open. */
export function addDeal(db: DatabaseSync, companyId: string, won: boolean): string {
  const id = randomUUID();
  const stage = db
    .prepare(
      `SELECT s.id, s.pipeline_id FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
       WHERE p.key = 'commercial' AND s.kind = ? ORDER BY s.position LIMIT 1`,
    )
    .get(won ? 'won' : 'open') as { id: string; pipeline_id: string };
  db.prepare(
    `INSERT INTO deals (id, name, company_id, pipeline_id, stage_id, status, product, closed_amount_cents,
       probability_bps, closed_on, stage_entered_at, origin, created_by, created_at, updated_at)
     VALUES (?, 'Equipment deal', ?, ?, ?, ?, 'equipment', ?, 0, ?, ?, 'manual', 'test', ?, ?)`,
  ).run(
    id,
    companyId,
    stage.pipeline_id,
    stage.id,
    won ? 'won' : 'open',
    won ? 25_000_000 : null,
    won ? '2026-12-01' : null,
    NOW,
    NOW,
    NOW,
  );
  return id;
}

export function addMembership(
  db: DatabaseSync,
  companyId: string,
  openedOn: string,
  number: string,
): void {
  db.prepare(
    `INSERT INTO memberships (id, member_number, company_id, opened_on, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'test', ?, ?)`,
  ).run(randomUUID(), number, companyId, openedOn, NOW, NOW);
}

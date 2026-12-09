import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/** A company inserted directly, so deal tests do not depend on the companies module. */
export function addCompany(db: DatabaseSync, name = 'Acme Bakery LLC'): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO companies (id, legal_name, name_normalized, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'test', ?, ?)`,
  ).run(id, name, name.toLowerCase(), now, now);
  return id;
}

export function pipelineId(db: DatabaseSync, key = 'commercial'): string {
  const row = db.prepare('SELECT id FROM pipelines WHERE key = ?').get(key) as { id: string };
  return row.id;
}

export function stageId(db: DatabaseSync, pipeline: string, key: string): string {
  const row = db
    .prepare('SELECT id FROM pipeline_stages WHERE pipeline_id = ? AND key = ?')
    .get(pipeline, key) as { id: string };
  return row.id;
}

export function addContact(db: DatabaseSync, name = 'Pat Baker'): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO contacts (id, display_name, name_normalized, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'test', ?, ?)`,
  ).run(id, name, name.toLowerCase(), now, now);
  return id;
}

export function dealRow(db: DatabaseSync, id: string): Record<string, unknown> {
  return db.prepare('SELECT * FROM deals WHERE id = ?').get(id) as Record<string, unknown>;
}

export function eventsOf(db: DatabaseSync, dealId: string): Array<Record<string, unknown>> {
  return db.prepare('SELECT * FROM deal_events WHERE deal_id = ? ORDER BY id').all(dealId) as Array<
    Record<string, unknown>
  >;
}

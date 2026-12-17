import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';

/** An open relationship deal one of two companies being merged holds; the merge keeps every one. */
export type MergedRelationship = {
  id: string;
  name: string;
  pipeline_name: string;
  stage_name: string;
  owner_name: string | null;
};

/** The open relationship deals of both companies that the viewer sees, by pipeline then age. */
export function openRelationshipsOf(
  db: DatabaseSync,
  sight: Sight,
  companyIds: readonly [string, string],
): MergedRelationship[] {
  return db
    .prepare(
      `SELECT d.id, d.name, p.name AS pipeline_name, s.name AS stage_name,
              u.display_name AS owner_name
       FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.company_id IN (?, ?) AND d.status = 'open' AND d.archived_at IS NULL
         AND p.kind = 'relationship' AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY p.position, d.created_at, d.id`,
    )
    .all(...companyIds) as MergedRelationship[];
}

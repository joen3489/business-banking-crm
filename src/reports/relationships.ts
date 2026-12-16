import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { activeChoices } from '../domain/choices.ts';
import { PRODUCT_FAMILIES } from '../domain/vocab.ts';
import { ownerFilter } from '../http/pages/filters.ts';
import { basketOf } from '../http/pages/share-of-basket.ts';
import { dealPath } from '../http/paths.ts';
import { teamClause } from './team.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type RelationshipRow = {
  id: string;
  company_id: string;
  company_name: string;
  pipeline_name: string;
  stage_name: string;
  owner_name: string | null;
};

/** Open relationship deals the viewer sees, by pipeline and stage order, then company. */
function openRelationships(context: ReportContext): RelationshipRow[] {
  const { db, actor, filters } = context;
  const sql = [visibleSql(sightOf(db, actor), 'deals', 'd')];
  const params: string[] = [];
  const team = teamClause(db, filters.teamId, 'd');
  if (team) {
    sql.push(team);
  }
  const owner = ownerFilter('d.owner_id', filters.owner, actor.id);
  if (owner) {
    sql.push(owner.sql);
    params.push(...owner.params);
  }
  return db
    .prepare(
      `SELECT d.id, d.company_id, c.legal_name AS company_name, p.name AS pipeline_name,
              s.name AS stage_name, u.display_name AS owner_name
       FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       JOIN companies c ON c.id = d.company_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.status = 'open' AND d.archived_at IS NULL AND p.kind = 'relationship'
         AND p.archived = 0 AND ${sql.join(' AND ')}
       ORDER BY p.position, s.position, c.legal_name COLLATE NOCASE, d.id`,
    )
    .all(...params) as RelationshipRow[];
}

/**
 * Companies by relationship stage, each with the product deals the viewer sees on it: how many,
 * their open and weighted totals, and how many product families they cover.
 */
export function relationshipSections(context: ReportContext): Section[] {
  const { db, actor, today } = context;
  const sight = sightOf(db, actor);
  const familyCount = activeChoices(PRODUCT_FAMILIES).length;
  const rows: Cell[][] = openRelationships(context).map((row) => {
    const basket = basketOf(db, sight, row.company_id, today);
    return [
      { text: row.company_name, href: dealPath(row.id) },
      row.pipeline_name,
      row.stage_name,
      basket.deals.length,
      { cents: basket.openCents },
      { cents: basket.weightedCents },
      `${familyCount - basket.undiscussed.length} of ${familyCount}`,
      row.owner_name ?? 'Unassigned',
    ];
  });
  return [
    {
      slug: 'relationships',
      title: 'Relationships by stage',
      headers: [
        'Company',
        'Pipeline',
        'Stage',
        'Product deals',
        'Open',
        'Weighted',
        'Families covered',
        'Owner',
      ],
      rows,
      numeric: [4, 5, 6],
      empty: 'No company is on a relationship pipeline yet.',
    },
  ];
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { relationshipPipelines } from '../../domain/relationships.ts';
import { PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';

type PipelineDeal = {
  id: string;
  name: string;
  pipeline_name: string;
  kind: string;
  stage_name: string;
  product: string;
  owner_name: string | null;
};

/** The company's open deals the viewer sees, one per pipeline line: relationships first, then products. */
function openDealsByPipeline(db: DatabaseSync, sight: Sight, companyId: string): PipelineDeal[] {
  return db
    .prepare(
      `SELECT d.id, d.name, p.name AS pipeline_name, p.kind, s.name AS stage_name, d.product,
              u.display_name AS owner_name
       FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.company_id = ? AND d.status = 'open' AND d.archived_at IS NULL
         AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY p.kind = 'product', p.position, d.name COLLATE NOCASE, d.id`,
    )
    .all(companyId) as PipelineDeal[];
}

function startLink(companyId: string): SafeHtml {
  return html`<a class="button small" href="${companyPath(companyId, '/relationship')}"
    >Start relationship</a
  >`;
}

function pipelineLink(deal: PipelineDeal): SafeHtml {
  const product =
    deal.kind === 'product'
      ? html` · ${labelOf(PRODUCTS, deal.product)}`
      : html` · ${deal.name} · ${deal.owner_name ?? 'Unassigned'}`;
  return html`<li>
    <a href="${dealPath(deal.id)}"
      ><span class="muted">${deal.pipeline_name}:</span> ${deal.stage_name}${product}</a
    >
  </li>`;
}

/**
 * "Pipelines": every open deal line the company is on, as links, near the top of the company page:
 * each relationship (name, stage, owner), then each product deal. A writer can always start
 * another relationship; a company may hold several.
 */
export function pipelinesStrip(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const deals = openDealsByPipeline(db, sightOf(db, actor), companyId);
  const canStart = actor.role !== 'analyst' && relationshipPipelines(db).length > 0;
  return html`<nav class="pipelines-strip" aria-label="Pipelines">
    <strong>Pipelines</strong>
    ${
      deals.length
        ? html`<ul>
            ${deals.map(pipelineLink)}
          </ul>`
        : html`<span class="muted">Not on any pipeline</span>`
    }
    ${canStart ? startLink(companyId) : ''}
  </nav>`;
}

type LinkedRelationship = { id: string; name: string; stage_name: string };

/** The relationship the product deal was added from, when the viewer sees it. */
function linkedRelationship(
  db: DatabaseSync,
  sight: Sight,
  relationshipDealId: string | null,
): LinkedRelationship[] {
  if (!relationshipDealId) {
    return [];
  }
  return db
    .prepare(
      `SELECT d.id, d.name, s.name AS stage_name FROM deals d
       JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.id = ? AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .all(relationshipDealId) as LinkedRelationship[];
}

/**
 * "Part of the relationship: Saltmarsh treasury (Discovery)" on a product deal's page: the
 * relationship it was added from, else each open relationship of its company the viewer sees.
 */
export function relationshipLine(
  db: DatabaseSync,
  sight: Sight,
  deal: { company_id: string; pipeline_kind: string; relationship_deal_id: string | null },
): SafeHtml | '' {
  if (deal.pipeline_kind !== 'product') {
    return '';
  }
  const linked = linkedRelationship(db, sight, deal.relationship_deal_id);
  const relations = linked.length
    ? linked
    : openDealsByPipeline(db, sight, deal.company_id).filter((row) => row.kind === 'relationship');
  return relations.length
    ? html`<p class="relationship-line">
        ${relations.map(
          (row) =>
            html`<a href="${dealPath(row.id)}"
              >Part of the relationship: ${row.name} (${row.stage_name})</a
            > `,
        )}
      </p>`
    : '';
}

/** "Relationships: Saltmarsh treasury (Discovery, Dana Reyes) · …" above the share of basket. */
export function companyRelationshipsLine(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
): SafeHtml | '' {
  const relations = openDealsByPipeline(db, sightOf(db, actor), companyId).filter(
    (row) => row.kind === 'relationship',
  );
  if (relations.length === 0) {
    return '';
  }
  const links = relations.map(
    (row, index) =>
      html`${index ? ' · ' : ''}<a href="${dealPath(row.id)}">${row.name}</a> (${row.stage_name},
        ${row.owner_name ?? 'Unassigned'})`,
  );
  return html`<p class="basket-relationships"><strong>Relationships:</strong> ${links}</p>`;
}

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
  pipeline_name: string;
  kind: string;
  stage_name: string;
  product: string;
};

/** The company's open deals the viewer sees, one per pipeline line: relationships first, then products. */
function openDealsByPipeline(db: DatabaseSync, sight: Sight, companyId: string): PipelineDeal[] {
  return db
    .prepare(
      `SELECT d.id, p.name AS pipeline_name, p.kind, s.name AS stage_name, d.product
       FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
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
  const product = deal.kind === 'product' ? html` · ${labelOf(PRODUCTS, deal.product)}` : '';
  return html`<li>
    <a href="${dealPath(deal.id)}"
      ><span class="muted">${deal.pipeline_name}:</span> ${deal.stage_name}${product}</a
    >
  </li>`;
}

/**
 * "Pipelines": every pipeline the company is on, as links, near the top of the company page. With
 * no open relationship (that the viewer sees) a writer gets "Start relationship".
 */
export function pipelinesStrip(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const deals = openDealsByPipeline(db, sightOf(db, actor), companyId);
  const related = deals.some((deal) => deal.kind === 'relationship');
  const canStart = !related && actor.role !== 'analyst' && relationshipPipelines(db).length > 0;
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

/** "Part of the relationship with Saltmarsh Seafood Co (Discovery)" on a product deal's page. */
export function relationshipLine(
  db: DatabaseSync,
  sight: Sight,
  deal: { company_id: string; company_name: string; pipeline_kind: string },
): SafeHtml | '' {
  if (deal.pipeline_kind !== 'product') {
    return '';
  }
  const relations = openDealsByPipeline(db, sight, deal.company_id).filter(
    (row) => row.kind === 'relationship',
  );
  return relations.length
    ? html`<p class="relationship-line">
        ${relations.map(
          (row) =>
            html`<a href="${dealPath(row.id)}"
              >Part of the relationship with ${deal.company_name} (${row.stage_name})</a
            > `,
        )}
      </p>`
    : '';
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { relationshipPipelines } from '../../domain/relationships.ts';
import { AppError } from '../../errors.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb, cancelLink } from './record-layout.ts';
import { dateField, moneyField, postForm, selectField } from './widgets.ts';

registerSavedNotice(
  'relationship',
  () => html`<p class="notice" role="status">Saved. Relationship started.</p>`,
);

type OpenRelationship = { id: string; pipeline_id: string; pipeline_name: string; stage: string };

/** The company's open relationship deals the viewer sees. */
function openRelationships(db: DatabaseSync, actor: Actor, companyId: string): OpenRelationship[] {
  return db
    .prepare(
      `SELECT d.id, d.pipeline_id, p.name AS pipeline_name, s.name AS stage
       FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.company_id = ? AND d.status = 'open' AND p.kind = 'relationship'
         AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}`,
    )
    .all(companyId) as OpenRelationship[];
}

function alreadyOn(rows: OpenRelationship[]): SafeHtml | '' {
  if (rows.length === 0) {
    return '';
  }
  return html`<p>
    Already on:
    ${rows.map(
      (row) => html`<a href="${dealPath(row.id)}">${row.pipeline_name} (${row.stage})</a> `,
    )}
  </p>`;
}

/** "Start relationship": the company goes on a relationship pipeline's first stage, with no product. */
export function startRelationshipPage(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const company = db
    .prepare('SELECT legal_name FROM companies WHERE id = ? AND archived_at IS NULL')
    .get(companyId) as { legal_name: string } | undefined;
  if (!company) {
    throw new AppError(404, 'Company not found');
  }
  const existing = openRelationships(db, actor, companyId);
  const taken = new Set(existing.map((row) => row.pipeline_id));
  const free = relationshipPipelines(db).filter((row) => !taken.has(row.id));
  const back = companyPath(companyId);
  const form = postForm(
    companyPath(companyId, '/relationship'),
    'Start relationship',
    [
      selectField(
        'Pipeline',
        'pipelineId',
        free.map((row) => [row.id, row.name] as const),
        free[0]?.id ?? '',
      ),
      moneyField('Estimated relationship size (optional)', 'estimatedSizeDollars', null),
      dateField('Expected to bank with us by (optional)', 'expectedCloseOn'),
    ],
    undefined,
    { extraButton: cancelLink(back) },
  );
  const body = free.length
    ? form
    : html`<p>This company is on every relationship pipeline already.</p>`;
  return layout(
    'Start relationship',
    html`${breadcrumb(company.legal_name, back, 'Start relationship')}
    ${pageHeader(
      'Start relationship',
      `${company.legal_name} goes on the relationship pipeline with no product. Add product deals from the relationship as the conversation finds them.`,
    )}
    ${alreadyOn(existing)} ${card('Relationship', body)}`,
  );
}

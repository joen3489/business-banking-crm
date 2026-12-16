import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { pipelineProducts } from '../../domain/products.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import { postForm, selectField, table, textField } from './widgets.ts';

type PipelineRow = { id: string; name: string; version: number };

const BACK = '/admin/pipelines';
type StageRow = {
  id: string;
  name: string;
  kind: string;
  built_in: number;
  default_probability_bps: number;
  version: number;
  open_deals: number;
};

function stagesOf(db: DatabaseSync, sight: Sight, pipelineId: string): StageRow[] {
  return db
    .prepare(
      `SELECT s.id, s.name, s.kind, s.built_in, s.default_probability_bps, s.version,
              (SELECT count(*) FROM deals d WHERE d.stage_id = s.id AND d.status = 'open'
                 AND ${visibleSql(sight, 'deals', 'd')}) AS open_deals
       FROM pipeline_stages s WHERE s.pipeline_id = ? AND s.archived = 0 ORDER BY s.position, s.id`,
    )
    .all(pipelineId) as StageRow[];
}

function archivedStages(db: DatabaseSync, pipelineId: string): SafeHtml {
  const rows = db
    .prepare(
      `SELECT id, name, version FROM pipeline_stages
       WHERE pipeline_id = ? AND archived = 1 ORDER BY position, id`,
    )
    .all(pipelineId) as { id: string; name: string; version: number }[];
  if (!rows.length) {
    return html``;
  }
  const items = rows.map((stage) => {
    const action = `/admin/pipelines/stages/${encodeURIComponent(stage.id)}/unarchive`;
    return html`<li>${stage.name} ${postForm(action, 'Unarchive', [], stage.version)}</li>`;
  });
  return html`<details class="add">
    <summary>Archived stages (${rows.length})</summary>
    <ul>
      ${items}
    </ul>
  </details>`;
}

const percentText = (bps: number): string => String(bps / 100);

/** What a manager reads where an admin sees the forms. */
export const ADMIN_CHANGES =
  'An admin makes changes to pipelines, stages, probabilities and products.';

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Archive, with a confirmation that says what it affects. With open deals still in the way, the
 * line says to move them first and there is no button.
 */
export function archiveConfirm(
  action: string,
  version: number,
  what: { openDeals: number; where: string; afterwards: string; blocking: boolean },
): SafeHtml {
  const deals = what.openDeals === 0 ? 'No open deals' : plural(what.openDeals, 'open deal');
  const used = `${deals} ${what.openDeals === 1 ? 'uses' : 'use'} ${what.where}.`;
  if (what.blocking && what.openDeals > 0) {
    return html`<span class="muted">${used} Move them first.</span>`;
  }
  return postForm(action, 'Archive', [], version, { confirmText: `${used} ${what.afterwards}` });
}

function stageActions(stage: StageRow): SafeHtml {
  const base = `/admin/pipelines/stages/${encodeURIComponent(stage.id)}`;
  const fields = [textField('Name', 'name', stage.name, { required: true, max: 60 })];
  if (stage.kind === 'open') {
    fields.push(
      textField(
        'Default probability (%)',
        'defaultProbabilityPercent',
        percentText(stage.default_probability_bps),
        {
          required: true,
          max: 7,
        },
      ),
    );
  }
  const edit = addDetails({
    id: `edit-${stage.id}`,
    summary: 'Edit',
    formAction: `${base}/update`,
    body: postForm(`${base}/update`, 'Save', fields, stage.version),
  });
  const direction = (value: string) =>
    html`<input type="hidden" name="direction" value="${value}" />`;
  const reorder =
    stage.kind === 'open' && !stage.built_in
      ? html`${postForm(`${base}/move`, 'Up', [direction('up')], stage.version, { small: true })}
        ${postForm(`${base}/move`, 'Down', [direction('down')], stage.version, { small: true })}`
      : '';
  const archive = stage.built_in
    ? ''
    : archiveConfirm(`${base}/archive`, stage.version, {
        openDeals: stage.open_deals,
        where: 'this stage',
        afterwards: 'It leaves the board; closed deals keep it in their history.',
        blocking: true,
      });
  return html`<div class="actions">${edit} ${reorder} ${archive}</div>`;
}

function stageRowHtml(stage: StageRow, canEdit: boolean): SafeHtml {
  const kindPill =
    stage.kind === 'open'
      ? ''
      : pill(stage.kind === 'won' ? 'Won' : 'Lost', stage.kind === 'won' ? 'good' : 'bad');
  return html`<tr>
    <td>
      <strong>${stage.name}</strong> ${kindPill} ${stage.built_in ? pill('Built in', 'info') : ''}
    </td>
    <td>${percentText(stage.default_probability_bps)}%</td>
    <td>${stage.open_deals}</td>
    ${canEdit ? html`<td>${stageActions(stage)}</td>` : ''}
  </tr>`;
}

function pipelineActions(pipeline: PipelineRow, openDeals: number): SafeHtml {
  const base = `/admin/pipelines/${encodeURIComponent(pipeline.id)}`;
  const rename = addDetails({
    id: `rename-${pipeline.id}`,
    summary: 'Rename pipeline',
    formAction: `${base}/rename`,
    body: postForm(
      `${base}/rename`,
      'Save',
      [textField('Name', 'name', pipeline.name, { required: true, max: 60 })],
      pipeline.version,
    ),
  });
  const archive = archiveConfirm(`${base}/archive`, pipeline.version, {
    openDeals,
    where: 'this pipeline',
    afterwards: 'It is no longer offered for new deals.',
    blocking: true,
  });
  return html`<div class="actions">${rename} ${archive}</div>`;
}

/** The products whose deals live in this pipeline; admins change them on Settings, Products. */
function productLine(db: DatabaseSync, pipelineId: string): SafeHtml {
  const names = pipelineProducts(db, pipelineId).map(([, label]) => label);
  const listed = names.length ? names.join(', ') : 'None yet';
  return html`<p class="muted">
    Products: ${listed} · <a href="/admin/products">Products settings</a>
  </p>`;
}

function pipelineCard(
  db: DatabaseSync,
  sight: Sight,
  pipeline: PipelineRow,
  canEdit: boolean,
): SafeHtml {
  const stages = stagesOf(db, sight, pipeline.id);
  const headers = ['Stage', 'Probability', 'Open deals', ...(canEdit ? [''] : [])];
  const rows = table(
    headers,
    stages.map((stage) => stageRowHtml(stage, canEdit)),
    'No stages.',
    [2, 3],
  );
  if (!canEdit) {
    return card(
      pipeline.name,
      html`${productLine(db, pipeline.id)}
        <div class="scroll-x">${rows}</div>`,
    );
  }
  const openDeals = stages.reduce((sum, stage) => sum + stage.open_deals, 0);
  const openStages = stages.filter((stage) => stage.kind === 'open');
  const action = `/admin/pipelines/${encodeURIComponent(pipeline.id)}/stages`;
  const add = addDetails({
    id: `add-${pipeline.id}`,
    summary: 'Add a stage',
    formAction: action,
    body: postForm(action, 'Add stage', [
      textField('Name', 'name', '', { required: true, max: 60 }),
      selectField(
        'Place after',
        'afterStageId',
        openStages.map((stage) => [stage.id, stage.name] as const),
        '',
        'By its probability, before the first higher stage',
      ),
      textField('Default probability (%)', 'defaultProbabilityPercent', '50', { max: 7 }),
    ]),
  });
  return card(
    pipeline.name,
    html`${pipelineActions(pipeline, openDeals)} ${productLine(db, pipeline.id)}
      <div class="scroll-x">${rows}</div>
      ${add} ${archivedStages(db, pipeline.id)}`,
  );
}

/** Every pipeline's stages, for admins to add, rename, reorder and archive; managers read them. */
export function pipelineAdminPage(db: DatabaseSync, sight: Sight, canEdit: boolean): SafeHtml {
  const pipelines = db
    .prepare(`SELECT id, name, version FROM pipelines WHERE archived = 0 ORDER BY position`)
    .all() as PipelineRow[];
  const newPipeline = card(
    'New pipeline',
    addDetails({
      id: 'add-pipeline',
      summary: 'Add a pipeline',
      formAction: BACK,
      body: postForm(BACK, 'Add pipeline', [
        textField('Name', 'name', '', { required: true, max: 60 }),
      ]),
    }),
  );
  return layout(
    'Pipelines',
    html`${pageHeader(
      'Pipelines',
      canEdit
        ? 'The first stage and the won and lost stages are built in: they can be renamed but not removed or moved. The chance to close must rise as stages advance.'
        : ADMIN_CHANGES,
    )}
    ${pipelines.map((pipeline) => pipelineCard(db, sight, pipeline, canEdit))}
    ${canEdit ? newPipeline : ''}`,
  );
}

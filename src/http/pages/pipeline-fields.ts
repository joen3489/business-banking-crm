import type { DatabaseSync } from 'node:sqlite';
import { customFields } from '../../domain/custom-fields.ts';
import { hiddenDealFields, hideableFor } from '../../domain/hidden-fields.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { addDetails } from './record-layout.ts';
import { checkboxField, postForm } from './widgets.ts';

/** Custom deal fields limited to this pipeline, by label, for the "Fields" fold. */
function ownCustomFields(db: DatabaseSync, pipelineId: string): string[] {
  return customFields(db, 'deal')
    .filter((field) => field.pipelines?.split(',').includes(pipelineId))
    .map((field) => field.label);
}

/**
 * Settings, Pipelines, Fields: which optional built-in fields this pipeline's deals show. Only
 * admins define custom fields, so only they get the link to Custom fields settings.
 */
export function pipelineFieldsFold(
  db: DatabaseSync,
  pipeline: { id: string; version: number; kind: string },
  isAdmin: boolean,
): SafeHtml {
  const hidden = hiddenDealFields(db, pipeline.id);
  const offered = hideableFor(pipeline.kind);
  const action = `/admin/pipelines/${encodeURIComponent(pipeline.id)}/fields`;
  const boxes = offered.map(([key, label]) =>
    checkboxField(`Hide ${label}`, `hide_${key}`, hidden.has(key)),
  );
  const own = ownCustomFields(db, pipeline.id);
  const custom = html`<p class="muted">
    Custom fields only for this pipeline:
    ${own.length ? own.join(', ') : 'none'}${
      isAdmin ? html` · <a href="/admin/custom-fields">Custom fields settings</a>` : ''
    }
  </p>`;
  const shown = offered.filter(([key]) => !hidden.has(key)).length;
  return addDetails({
    id: `fields-${pipeline.id}`,
    summary: `Fields (${offered.length - shown} hidden)`,
    formAction: action,
    body: html`<p class="sub">
        Hidden fields leave this pipeline's deal forms and pages. Values already saved stay, and
        still show in history and CSV exports.
      </p>
      ${postForm(action, 'Save fields', boxes, pipeline.version)} ${custom}`,
  });
}

import type { DatabaseSync } from 'node:sqlite';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

type StageRow = { id: string; name: string; pipeline: string };

/** The stage filter: one choice list, its stages grouped under their pipeline, so 22 stages read as two short lists. */
export function stageSelect(db: DatabaseSync, selected: string): SafeHtml {
  const rows = db
    .prepare(
      `SELECT s.id, s.name, p.name AS pipeline
       FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
       WHERE s.archived = 0 AND p.archived = 0 ORDER BY p.position, s.position`,
    )
    .all() as StageRow[];
  const pipelines = [...new Set(rows.map((row) => row.pipeline))];
  const groups = pipelines.map(
    (pipeline) =>
      html`<optgroup label="${pipeline}">
        ${rows
          .filter((row) => row.pipeline === pipeline)
          .map(
            (row) =>
              html`<option value="${row.id}" ${row.id === selected ? 'selected' : ''}>
                ${row.name}
              </option>`,
          )}
      </optgroup>`,
  );
  return html`<label
    >Stage
    <select name="stageId">
      <option value="">All stages</option>
      ${groups}
    </select></label
  >`;
}

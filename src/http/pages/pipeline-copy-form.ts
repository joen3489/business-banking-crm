import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { addDetails } from './record-layout.ts';
import { postForm, textField } from './widgets.ts';

const plural = (count: string, word: string) => `${count} ${word}${count === '1' ? '' : 's'}`;

/** Where a copy lands: Settings, Pipelines, saying what came across. */
export function copiedPath(result: unknown): string {
  const copied = result as {
    stages: number;
    rules: number;
    tasks: number;
    productOnly: number;
  };
  const query = new URLSearchParams({
    saved: 'pipeline-copy',
    stages: String(copied.stages),
    rules: String(copied.rules),
    tasks: String(copied.tasks),
    productOnly: String(copied.productOnly),
  });
  return `/admin/pipelines?${query.toString()}`;
}

registerSavedNotice('pipeline-copy', (query) => {
  const count = (name: string) => query.get(name) ?? '0';
  const left = count('productOnly');
  const leftLine =
    left === '0'
      ? ''
      : ` ${left === '1' ? '1 rule or task' : `${left} rules or tasks`} for named products stayed with the original, since products belong to one pipeline.`;
  return html`<p class="notice" role="status">
    Pipeline copied: ${plural(count('stages'), 'stage')},
    ${plural(count('rules'), 'required field')} and
    ${plural(count('tasks'), 'stage task')}.${leftLine}
  </p>`;
});

/** "Copy pipeline": a new pipeline with this one's stages, stage rules, stage tasks and hidden fields. */
export function copyPipelineFold(pipeline: { id: string; name: string }): SafeHtml {
  const action = `/admin/pipelines/${encodeURIComponent(pipeline.id)}/copy`;
  return addDetails({
    id: `copy-${pipeline.id}`,
    summary: 'Copy pipeline',
    formAction: action,
    body: html`<p class="muted">
        Makes a new pipeline with these stages, probabilities, stage rules, stage tasks and hidden
        fields. Deals and products stay here.
      </p>
      ${postForm(action, 'Copy pipeline', [
        textField('Name of the copy', 'name', `${pipeline.name} (copy)`, {
          required: true,
          max: 60,
        }),
      ])}`,
  });
}

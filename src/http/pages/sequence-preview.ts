import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { mergeTemplate, stepsWithTemplates } from '../../sequences/plan.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { selectField } from './widgets.ts';

type Sample = { id: string; display_name: string };

/** The contacts a preview can be shown for: those with an email address, the viewer's own first. */
function sampleChoices(db: DatabaseSync, actor: Actor): Sample[] {
  return db
    .prepare(
      `SELECT DISTINCT c.id, c.display_name FROM contacts c
       JOIN contact_methods m ON m.contact_id = c.id AND m.kind = 'email'
       WHERE c.archived_at IS NULL
       ORDER BY c.owner_id = ? DESC, c.display_name COLLATE NOCASE LIMIT 40`,
    )
    .all(actor.id) as Sample[];
}

/** Each step as the sample contact would receive it, with unknown or empty merge fields flagged. */
export function previewCard(
  db: DatabaseSync,
  actor: Actor,
  sequenceId: string,
  sampleId: string,
): SafeHtml {
  const choices = sampleChoices(db, actor);
  const chosen = choices.find((choice) => choice.id === sampleId) ?? choices[0];
  const picker = html`<form class="filters" method="get">
    ${selectField(
      'Sample contact',
      'sample',
      choices.map((c) => [c.id, c.display_name]),
      chosen?.id,
    )}
    <button type="submit">Preview</button>
  </form>`;
  if (!chosen) {
    return card('Preview', html`<p>Add a contact with an email address to preview.</p>`);
  }
  const target = { contactId: chosen.id, dealId: null, companyId: null };
  const steps = stepsWithTemplates(db, sequenceId).map((step) => {
    const merged = mergeTemplate(
      db,
      step.template,
      actor,
      target,
      configuredToday(),
      sightOf(db, actor),
    );
    const warning =
      merged.flagged.length > 0
        ? html`<p class="field-warning">
            Needs attention: ${merged.flagged.map((f) => `{{${f}}} `)}
          </p>`
        : '';
    return html`<section>
      <h3>Step ${step.position}: ${merged.subject}</h3>
      ${warning}
      <pre class="template-body">${merged.body}</pre>
    </section>`;
  });
  return card('Preview', html`${picker}${steps}`);
}

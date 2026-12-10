import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { TemplateRow } from '../../commands/email-templates.ts';
import { MERGE_FIELDS } from '../../domain/email-merge.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import { postForm, textAreaField, textField } from './widgets.ts';

export type TemplateScope = 'shared' | 'personal';

export const templateBase = (scope: TemplateScope): string =>
  scope === 'shared' ? '/admin/email-templates' : '/email/templates';

function loadTemplates(db: DatabaseSync, actor: Actor, scope: TemplateScope): TemplateRow[] {
  const where =
    scope === 'shared' ? "scope = 'shared'" : "scope = 'personal' AND owner_user_id = ?";
  const sql = `SELECT * FROM email_templates WHERE ${where} ORDER BY archived_at IS NOT NULL, name COLLATE NOCASE`;
  const rows = db.prepare(sql);
  return (scope === 'shared' ? rows.all() : rows.all(actor.id)) as TemplateRow[];
}

function editFields(row: TemplateRow | null): SafeHtml[] {
  return [
    textField('Name', 'name', row?.name ?? '', { required: true, max: 120 }),
    textField('Subject', 'subject', row?.subject ?? '', { max: 500 }),
    textAreaField('Message', 'body', row?.body ?? '', 20_000),
  ];
}

function templateCard(row: TemplateRow, base: string, writable: boolean): SafeHtml {
  const path = `${base}/${encodeURIComponent(row.id)}`;
  const archived = row.archived_at ? pill('Archived', 'warn') : '';
  const toggle = row.archived_at ? 'restore' : 'archive';
  const label = toggle === 'restore' ? 'Restore' : 'Archive';
  const edit = writable
    ? html`${addDetails({
        id: `edit-${row.id}`,
        summary: 'Edit',
        formAction: `${path}/update`,
        body: postForm(`${path}/update`, 'Save', editFields(row), row.version),
      })}${postForm(`${path}/${toggle}`, label, [], row.version)}`
    : '';
  return card(
    row.name,
    html`${archived}
      <p><strong>${row.subject}</strong></p>
      <pre class="template-body">${row.body}</pre>
      ${edit}`,
  );
}

function fieldHelp(): SafeHtml {
  const items = MERGE_FIELDS.map((field) => html`<li><code>{{${field}}}</code></li>`);
  return html`<p class="muted">
      Merge fields are filled in when a banker applies the template. A field with no value is left
      visible and flagged before sending.
    </p>
    <ul class="merge-fields">
      ${items}
    </ul>`;
}

/** One list of templates with an add form: shared (Settings) or the banker's own. */
export function templatesPage(
  db: DatabaseSync,
  actor: Actor,
  scope: TemplateScope,
  writable: boolean,
): SafeHtml {
  const base = templateBase(scope);
  const title = scope === 'shared' ? 'Email templates' : 'My email templates';
  const subtitle =
    scope === 'shared'
      ? 'Shared with every banker on the compose page. Admins and managers manage them.'
      : 'Only you see these on the compose page.';
  const cards = loadTemplates(db, actor, scope).map((row) => templateCard(row, base, writable));
  const add = writable
    ? card('Add a template', postForm(base, 'Add template', editFields(null)))
    : '';
  return layout(
    title,
    html`${pageHeader(title, subtitle)}
    ${cards.length > 0 ? cards : card('Templates', html`<p>No templates yet.</p>`)} ${add}
    ${card('Merge fields', fieldHelp())}`,
  );
}

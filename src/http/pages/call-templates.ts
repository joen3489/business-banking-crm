import type { DatabaseSync } from 'node:sqlite';
import type { CallTemplateRow } from '../../commands/call-templates.ts';
import { CALL_TYPES, callTypeLabel } from '../../domain/call-types.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { foldCard } from './phone-fold.ts';
import { addDetails } from './record-layout.ts';
import { postForm, selectField, textAreaField, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

export const CALL_TEMPLATES_PATH = '/admin/call-templates';

const TYPE_OPTIONS: Option[] = CALL_TYPES.map(([key, label]) => [key, label] as const);

function loadTemplates(db: DatabaseSync): CallTemplateRow[] {
  return db
    .prepare(
      `SELECT * FROM call_templates ORDER BY archived_at IS NOT NULL, name COLLATE NOCASE, id`,
    )
    .all() as CallTemplateRow[];
}

function editFields(row: CallTemplateRow | null): SafeHtml[] {
  return [
    textField('Name', 'name', row?.name ?? '', { required: true, max: 120 }),
    selectField('Call type', 'callType', TYPE_OPTIONS, row?.call_type ?? '', 'Any type'),
    textAreaField('Outline (headings for the notes)', 'body', row?.body ?? '', 20_000, 8),
  ];
}

function templateCard(row: CallTemplateRow): SafeHtml {
  const path = `${CALL_TEMPLATES_PATH}/${encodeURIComponent(row.id)}`;
  const archived = row.archived_at ? pill('Archived', 'warn') : '';
  const type = row.call_type ? pill(callTypeLabel(row.call_type), 'info') : '';
  const toggle = row.archived_at ? 'restore' : 'archive';
  const edit = addDetails({
    id: `edit-${row.id}`,
    summary: 'Edit',
    formAction: `${path}/update`,
    body: postForm(`${path}/update`, 'Save', editFields(row), row.version),
  });
  const change = postForm(
    `${path}/${toggle}`,
    toggle === 'restore' ? 'Restore' : 'Archive',
    [],
    row.version,
  );
  return foldCard(
    row.name,
    html`${archived}${type}
      <pre class="template-body">${row.body}</pre>
      ${edit}${change}`,
  );
}

/**
 * Settings, Call report templates: shared outlines for call and meeting notes. On the phone each
 * template folds to its name.
 */
export function callTemplatesPage(db: DatabaseSync): SafeHtml {
  const rows = loadTemplates(db);
  const cards =
    rows.length > 0 ? rows.map(templateCard) : [card('Templates', html`<p>No templates yet.</p>`)];
  return layout(
    'Call report templates',
    html`${pageHeader(
      'Call report templates',
      'Outlines for call and meeting notes. Bankers pick one on Log a call, Log a meeting and After the meeting; it fills the notes box with these headings. Admins and managers manage them.',
    )}
    ${cards}
    ${card('Add a template', postForm(CALL_TEMPLATES_PATH, 'Add template', editFields(null)))}`,
  );
}

registerSavedNotice('call-template', () => html`<p class="notice" role="status">Saved.</p>`);

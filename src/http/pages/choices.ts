import type { DatabaseSync } from 'node:sqlite';
import { choiceRows } from '../../domain/choices.ts';
import type { ChoiceRow } from '../../domain/choices.ts';
import { CHOICE_LISTS } from '../../domain/vocab.ts';
import { OBJECT_TITLES, customFields, CUSTOM_OBJECTS } from '../../domain/custom-fields.ts';
import { choiceListAnchor } from './custom-fields.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import { postForm, table, textField } from './widgets.ts';

const BASE = '/admin/choices';

function directionField(value: string): SafeHtml {
  return html`<input type="hidden" name="direction" value="${value}" />`;
}

function rowActions(row: ChoiceRow): SafeHtml {
  const base = `${BASE}/${encodeURIComponent(row.id)}`;
  if (row.archived) {
    return html`<div class="actions">
      ${postForm(`${base}/restore`, 'Restore', [], row.version, { small: true })}
    </div>`;
  }
  const rename = addDetails({
    id: `rename-${row.id}`,
    summary: 'Rename',
    formAction: `${base}/relabel`,
    body: postForm(
      `${base}/relabel`,
      'Save',
      [textField('Label', 'label', row.label, { required: true, max: 60 })],
      row.version,
    ),
  });
  const move = [
    postForm(`${base}/move`, 'Up', [directionField('up')], row.version, { small: true }),
    postForm(`${base}/move`, 'Down', [directionField('down')], row.version, { small: true }),
  ];
  const archive = row.locked ? '' : postForm(`${base}/archive`, 'Archive', [], row.version);
  return html`<div class="actions">${rename} ${move} ${archive}</div>`;
}

function rowHtml(row: ChoiceRow): SafeHtml {
  const marks = [
    row.locked ? pill('Used by the system', 'info') : '',
    row.archived ? pill('Archived', 'neutral') : '',
  ];
  return html`<tr>
    <td>
      <strong>${row.label}</strong> ${marks}
      <div class="sub">Stored as <code>${row.value}</code></div>
    </td>
    <td>${rowActions(row)}</td>
  </tr>`;
}

function listCard(db: DatabaseSync, name: string, title: string): SafeHtml {
  const rows = choiceRows(db, name);
  const active = rows.filter((row) => !row.archived);
  const archived = rows.filter((row) => row.archived);
  const add = addDetails({
    id: `add-${name}`,
    summary: 'Add a choice',
    formAction: BASE,
    body: postForm(BASE, 'Add choice', [
      html`<input type="hidden" name="list" value="${name}" />`,
      textField('Label', 'label', '', { required: true, max: 60 }),
    ]),
  });
  return card(
    title,
    html`<div class="scroll-x">
        ${table(['Choice', ''], [...active, ...archived].map(rowHtml), 'No choices.')}
      </div>
      ${add}`,
  );
}

/** The lists of custom choice fields, one card each, titled by record type and field. */
function customListCards(db: DatabaseSync): SafeHtml[] {
  return CUSTOM_OBJECTS.flatMap((object) =>
    customFields(db, object, true).flatMap((field) =>
      field.choice_list
        ? html`<div id="${choiceListAnchor(field.choice_list)}">
            ${listCard(db, field.choice_list, `${OBJECT_TITLES[object]}: ${field.label}`)}
          </div>`
        : [],
    ),
  );
}

/** Every admin-managed choice list, for admins to add, rename, reorder, archive and restore values. */
export function choiceListsPage(db: DatabaseSync): SafeHtml {
  return layout(
    'Choice lists',
    html`${pageHeader(
      'Choice lists',
      'The options in pickers across the CRM. Archiving hides a choice from new records; records that already use it keep it. Choices marked "Used by the system" can be renamed and moved but not archived.',
    )}
    ${CHOICE_LISTS.map((list) => listCard(db, list.name, list.title))} ${customListCards(db)}`,
  );
}

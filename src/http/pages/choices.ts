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
      <details class="technical">
        <summary>Technical name</summary>
        Stored as <code>${row.value}</code>
      </details>
    </td>
    <td>${rowActions(row)}</td>
  </tr>`;
}

/** One list as a folded section; the list named by `?open=` starts open. */
function listSection(db: DatabaseSync, name: string, title: string, open: string): SafeHtml {
  const anchor = choiceListAnchor(name);
  const count = choiceRows(db, name).filter((row) => !row.archived).length;
  return html`<details class="card choice-list" id="${anchor}" ${anchor === open ? 'open' : ''}>
    <summary>
      <h2>${title}</h2>
      ${pill(`${count} choices`)}
    </summary>
    <div class="card-body">${listBody(db, name)}</div>
  </details>`;
}

function listBody(db: DatabaseSync, name: string): SafeHtml {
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
  return html`<div class="scroll-x">
      ${table(['Choice', ''], [...active, ...archived].map(rowHtml), 'No choices.')}
    </div>
    ${add}`;
}

type ListRef = { name: string; title: string };

/** The lists of custom choice fields, titled by record type and field. */
function customLists(db: DatabaseSync): ListRef[] {
  return CUSTOM_OBJECTS.flatMap((object) =>
    customFields(db, object, true).flatMap((field) =>
      field.choice_list
        ? [{ name: field.choice_list, title: `${OBJECT_TITLES[object]}: ${field.label}` }]
        : [],
    ),
  );
}

/** Every admin-managed choice list, for admins to add, rename, reorder, archive and restore values. */
export function choiceListsPage(db: DatabaseSync, open = ''): SafeHtml {
  const lists: ListRef[] = [...CHOICE_LISTS, ...customLists(db)];
  const index = lists.map(
    (list) =>
      html`<li>
        <a href="${BASE}?open=${choiceListAnchor(list.name)}#${choiceListAnchor(list.name)}"
          >${list.title}</a
        >
      </li>`,
  );
  return layout(
    'Choice lists',
    html`${pageHeader(
      'Choice lists',
      'The options in pickers across the CRM. Archiving hides a choice from new records; records that already use it keep it. Choices marked "Used by the system" can be renamed and moved but not archived. Products have their own page, Settings, Products.',
    )}
    ${card(
      'Jump to a list',
      html`<ul class="jump-links">
        ${index}
      </ul>`,
    )}
    ${lists.map((list) => listSection(db, list.name, list.title, open))}`,
  );
}

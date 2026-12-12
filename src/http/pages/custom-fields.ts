import type { DatabaseSync } from 'node:sqlite';
import {
  CUSTOM_KINDS,
  CUSTOM_OBJECTS,
  OBJECT_TITLES,
  customFields,
  productNames,
} from '../../domain/custom-fields.ts';
import type { CustomField, CustomObject } from '../../domain/custom-fields.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import { PRODUCTS } from '../../domain/vocab.ts';
import { checkboxField, vocabOptions, postForm, selectField, table, textField } from './widgets.ts';

const BASE = '/admin/custom-fields';

/** The anchor of a custom list's card on the Choice lists page. */
export function choiceListAnchor(listName: string): string {
  return `list-${listName.replaceAll(':', '-')}`;
}

function kindLabel(kind: string): string {
  return CUSTOM_KINDS.find(([value]) => value === kind)?.[1] ?? kind;
}

function directionField(value: string): SafeHtml {
  return html`<input type="hidden" name="direction" value="${value}" />`;
}

function listFlagFields(field?: CustomField): SafeHtml[] {
  return [
    checkboxField('Offer as a filter on the list page', 'filterable', field?.filterable === 1),
    checkboxField('Show as a column on the list page', 'showInList', field?.show_in_list === 1),
  ];
}

/** The product limit of a deal field: a multi-select; nothing chosen means every product. */
function productFields(object: CustomObject, field?: CustomField): SafeHtml[] {
  if (object !== 'deal') {
    return [];
  }
  const chosen = field?.products?.split(',') ?? [];
  return [
    selectField(
      'Show for products (none chosen: all)',
      'products',
      vocabOptions(PRODUCTS),
      chosen,
      undefined,
      true,
    ),
  ];
}

function editFields(field: CustomField): SafeHtml[] {
  return [
    textField('Label', 'label', field.label, { required: true, max: 60 }),
    textField('Help text', 'helpText', field.help_text ?? '', { max: 300 }),
    checkboxField('Flag as required', 'required', field.required === 1),
    ...listFlagFields(field),
    ...productFields(field.object, field),
  ];
}

function rowActions(field: CustomField): SafeHtml {
  const base = `${BASE}/${encodeURIComponent(field.id)}`;
  if (field.archived_at) {
    return html`<div class="actions">
      ${postForm(`${base}/restore`, 'Restore', [], field.version)}
    </div>`;
  }
  const rename = addDetails({
    id: `rename-${field.id}`,
    summary: 'Rename',
    formAction: `${base}/relabel`,
    body: postForm(`${base}/relabel`, 'Save', editFields(field), field.version),
  });
  const move = [
    postForm(`${base}/move`, 'Up', [directionField('up')], field.version),
    postForm(`${base}/move`, 'Down', [directionField('down')], field.version),
  ];
  return html`<div class="actions">
    ${rename} ${move} ${postForm(`${base}/archive`, 'Archive', [], field.version)}
  </div>`;
}

function fieldRow(field: CustomField): SafeHtml {
  const marks = [
    field.required ? pill('Required', 'info') : '',
    field.filterable ? pill('Filter', 'neutral') : '',
    field.show_in_list ? pill('Column', 'neutral') : '',
    field.products ? pill(`Products: ${productNames(field.products)}`, 'neutral') : '',
    field.archived_at ? pill('Archived', 'neutral') : '',
  ];
  const choices = field.choice_list
    ? html`<div class="sub">
        <a
          href="/admin/choices?open=${choiceListAnchor(field.choice_list)}#${choiceListAnchor(field.choice_list)}"
          >Edit its choices</a
        >
      </div>`
    : '';
  const help = field.help_text ? html`<div class="sub">${field.help_text}</div>` : '';
  return html`<tr>
    <td><strong>${field.label}</strong> ${marks}${help}${choices}</td>
    <td>${kindLabel(field.kind)}</td>
    <td><code>${field.key}</code></td>
    <td>${rowActions(field)}</td>
  </tr>`;
}

function addForm(object: CustomObject): SafeHtml {
  return addDetails({
    id: `add-${object}`,
    summary: 'Add a field',
    formAction: BASE,
    body: postForm(BASE, 'Add field', [
      html`<input type="hidden" name="object" value="${object}" />`,
      textField('Label', 'label', '', { required: true, max: 60 }),
      selectField('Kind', 'kind', [...CUSTOM_KINDS], 'text'),
      textField('Help text', 'helpText', '', { max: 300 }),
      checkboxField('Flag as required', 'required', false),
      ...listFlagFields(),
      ...productFields(object),
    ]),
  });
}

function objectCard(db: DatabaseSync, object: CustomObject): SafeHtml {
  const fields = customFields(db, object, true);
  const ordered = [...fields.filter((f) => !f.archived_at), ...fields.filter((f) => f.archived_at)];
  return card(
    OBJECT_TITLES[object],
    html`<div class="scroll-x">
        ${table(['Field', 'Kind', 'Stored as', ''], ordered.map(fieldRow), 'No custom fields yet.')}
      </div>
      ${addForm(object)}`,
  );
}

/** Settings, Custom fields: add, rename, reorder and archive the fields of each record type. */
export function customFieldsPage(db: DatabaseSync): SafeHtml {
  return layout(
    'Custom fields',
    html`${pageHeader(
      'Custom fields',
      'Extra details on records. Archiving hides a field from record pages; the values it holds stay in history and reports.',
    )}
    ${CUSTOM_OBJECTS.map((object) => objectCard(db, object))}`,
  );
}

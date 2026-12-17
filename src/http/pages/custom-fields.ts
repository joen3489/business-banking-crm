import type { DatabaseSync } from 'node:sqlite';
import {
  CUSTOM_KINDS,
  CUSTOM_OBJECTS,
  OBJECT_TITLES,
  customFields,
  inSectionOrder,
  scopeLine,
} from '../../domain/custom-fields.ts';
import type { CustomField, CustomObject } from '../../domain/custom-fields.ts';
import { deleteBlocker } from '../../domain/custom-field-delete.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import { PRODUCTS } from '../../domain/vocab.ts';
import { pipelineOptions } from './deal-data.ts';
import { errorNote } from '../field-errors.ts';
import type { FieldError } from '../field-errors.ts';
import {
  FieldHtml,
  checkboxField,
  vocabOptions,
  postForm,
  selectField,
  table,
  textField,
} from './widgets.ts';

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

/** The pipeline and product limits of a deal field: multi-selects; nothing chosen means all. */
function scopeFields(db: DatabaseSync, object: CustomObject, field?: CustomField): SafeHtml[] {
  if (object !== 'deal') {
    return [];
  }
  const chosen = field?.products?.split(',') ?? [];
  return [
    selectField(
      'Show in pipelines (none chosen: all)',
      'pipelines',
      pipelineOptions(db),
      field?.pipelines?.split(',') ?? [],
      undefined,
      true,
    ),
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

const sectionListId = (object: CustomObject) => `sections-${object}`;

/** Free text, with the record type's existing section names suggested as the banker types. */
function sectionInput(object: CustomObject, field?: CustomField): SafeHtml {
  const label = 'Section on the record page (blank: none)';
  const draw = (posted?: URLSearchParams, error?: FieldError) => {
    const { attributes, note } = errorNote('section', error);
    const value = posted ? (posted.get('section') ?? '') : (field?.section ?? '');
    return html`<label
      >${label}
      <input
        name="section"
        type="text"
        value="${value}"
        maxlength="40"
        list="${sectionListId(object)}"
        autocomplete="off"
        ${attributes}
      />${note}</label
    >`;
  };
  return new FieldHtml('section', label, draw);
}

/** The section names this record type already uses, offered in every section box on its card. */
function sectionSuggestions(object: CustomObject, fields: readonly CustomField[]): SafeHtml {
  const names = [...new Set(fields.flatMap((field) => (field.section ? [field.section] : [])))];
  return html`<datalist id="${sectionListId(object)}">
    ${names.sort().map((name) => html`<option value="${name}"></option>`)}
  </datalist>`;
}

function editFields(db: DatabaseSync, field: CustomField): SafeHtml[] {
  return [
    textField('Label', 'label', field.label, { required: true, max: 60 }),
    textField('Help text', 'helpText', field.help_text ?? '', { max: 300 }),
    sectionInput(field.object, field),
    checkboxField('Flag as required', 'required', field.required === 1),
    ...listFlagFields(field),
    ...scopeFields(db, field.object, field),
  ];
}

/** Delete when nothing uses the field; otherwise a line saying why, beside Archive. */
function deleteAction(db: DatabaseSync, field: CustomField, base: string): SafeHtml {
  const blocker = deleteBlocker(db, field);
  return blocker
    ? html`<span class="sub">Can't delete: ${blocker} Archive it instead.</span>`
    : postForm(`${base}/delete`, 'Delete', [], field.version, { variant: 'danger' });
}

function rowActions(db: DatabaseSync, field: CustomField): SafeHtml {
  const base = `${BASE}/${encodeURIComponent(field.id)}`;
  if (field.archived_at) {
    return html`<div class="actions">
      ${postForm(`${base}/restore`, 'Restore', [], field.version)} ${deleteAction(db, field, base)}
    </div>`;
  }
  const rename = addDetails({
    id: `rename-${field.id}`,
    summary: 'Rename',
    formAction: `${base}/relabel`,
    body: postForm(`${base}/relabel`, 'Save', editFields(db, field), field.version),
  });
  const move = [
    postForm(`${base}/move`, 'Up', [directionField('up')], field.version),
    postForm(`${base}/move`, 'Down', [directionField('down')], field.version),
  ];
  return html`<div class="actions">
    ${rename} ${move} ${postForm(`${base}/archive`, 'Archive', [], field.version)}
    ${deleteAction(db, field, base)}
  </div>`;
}

function fieldRow(db: DatabaseSync, field: CustomField): SafeHtml {
  const marks = [
    field.section ? pill(`Section: ${field.section}`, 'neutral') : '',
    field.required ? pill('Required', 'info') : '',
    field.filterable ? pill('Filter', 'neutral') : '',
    field.show_in_list ? pill('Column', 'neutral') : '',
    field.object === 'deal' ? pill(`Shows on: ${scopeLine(db, field)}`, 'neutral') : '',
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
    <td>${rowActions(db, field)}</td>
  </tr>`;
}

function addForm(db: DatabaseSync, object: CustomObject): SafeHtml {
  return addDetails({
    id: `add-${object}`,
    summary: 'Add a field',
    formAction: BASE,
    body: postForm(BASE, 'Add field', [
      html`<input type="hidden" name="object" value="${object}" />`,
      textField('Label', 'label', '', { required: true, max: 60 }),
      selectField('Kind', 'kind', [...CUSTOM_KINDS], 'text'),
      textField('Help text', 'helpText', '', { max: 300 }),
      sectionInput(object),
      checkboxField('Flag as required', 'required', false),
      ...listFlagFields(),
      ...scopeFields(db, object),
    ]),
  });
}

function objectCard(db: DatabaseSync, object: CustomObject): SafeHtml {
  const fields = customFields(db, object, true);
  const ordered = [
    ...inSectionOrder(fields.filter((field) => !field.archived_at)),
    ...fields.filter((field) => field.archived_at),
  ];
  return card(
    OBJECT_TITLES[object],
    html`<div class="scroll-x">
        ${table(
          ['Field', 'Kind', 'Stored as', ''],
          ordered.map((field) => fieldRow(db, field)),
          'No custom fields yet.',
        )}
      </div>
      ${addForm(db, object)} ${sectionSuggestions(object, fields)}`,
  );
}

/** Settings, Custom fields: add, rename, reorder and archive the fields of each record type. */
export function customFieldsPage(db: DatabaseSync): SafeHtml {
  return layout(
    'Custom fields',
    html`${pageHeader(
      'Custom fields',
      'Extra details on records. Archiving hides a field from record pages; the values it holds stay in history and reports. Up and Down move a field within its section. A field nothing uses yet can be deleted.',
    )}
    ${CUSTOM_OBJECTS.map((object) => objectCard(db, object))}`,
  );
}

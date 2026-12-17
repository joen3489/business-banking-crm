import {
  definitionQuery,
  FILTER_OPERATORS,
  MAX_FILTERS,
} from '../../reports/builder-definition.ts';
import type { BuilderDefinition, ReportFilter } from '../../reports/builder-definition.ts';
import { resolveObject } from '../../reports/builder-custom.ts';
import { RELATIVE_RANGES } from '../../reports/relative-dates.ts';
import { BUILDER_OBJECTS } from '../../reports/builder-fields.ts';
import type { BuilderField, BuilderObject } from '../../reports/builder-fields.ts';
import { ME, ME_LABEL, USER_LIST_LIMIT, emailOf, userCount } from '../../reports/builder-users.ts';
import { mayChange } from '../../reports/builder-saved.ts';
import type { SavedReport } from '../../reports/builder-saved.ts';
import { COUNT_SORT } from '../../reports/builder-definition.ts';
import type { Section } from '../../reports/table.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { breadcrumb, recordTitle } from './record-layout.ts';
import { card, csvButton, pageHeader, words } from './layout-widgets.ts';
import { columnGroups, nameChoices } from './report-columns.ts';
import { sectionTable } from './report-shell.ts';
import {
  checkboxField,
  postForm,
  selectField,
  textField,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';
import type { Vocabulary } from '../../domain/vocab.ts';

/** How each operator reads to a banker. */
const OPERATOR_WORDS: Record<string, string> = {
  eq: 'is',
  neq: 'is not',
  in: 'is one of',
  gte: 'at least',
  lte: 'at most',
  between: 'between',
  contains: 'contains',
  empty: 'is empty',
  not_empty: 'is not empty',
  relative: 'is in the period',
};

const OPERATOR_OPTIONS: Option[] = FILTER_OPERATORS.map(
  (operator) => [operator, OPERATOR_WORDS[operator] ?? words(operator)] as const,
);

const RELATIVE_OPTIONS: Option[] = RELATIVE_RANGES.map(([key, label]) => [key, label] as const);

/** Every field to group by, with a month and a quarter choice for each date field. */
function groupOptions(object: BuilderObject): Option[] {
  return object.fields.flatMap((item): Option[] => {
    const plain: Option = [item.key, item.label];
    if (item.type !== 'date') {
      return [plain];
    }
    return [
      [`${item.key}:month`, `${item.label} (by month)`],
      [`${item.key}:quarter`, `${item.label} (by quarter)`],
      plain,
    ];
  });
}

function fieldOptions(object: BuilderObject): Option[] {
  return object.fields.map((item) => [item.key, item.label] as const);
}

function columnBoxes(object: BuilderObject, chosen: string[]): SafeHtml {
  const sections = columnGroups(object).map(
    ({ heading, fields }) =>
      html`<div class="builder-column-group">
        <h4>${heading}</h4>
        ${fields.map(
          (item) =>
            html`<label class="builder-column"
              ><input
                type="checkbox"
                name="col"
                value="${item.key}"
                ${chosen.includes(item.key) ? 'checked' : ''}
              />
              ${item.label}</label
            >`,
        )}
      </div>`,
  );
  return html`<fieldset class="builder-columns">
    <legend>Columns</legend>
    ${sections}
  </fieldset>`;
}

/** Operators that compare one chosen value; `in` takes several choices from a vocabulary. */
const SINGLE_VALUE_OPERATORS = ['eq', 'neq'];

type FilterValue = { name: string; value: string; op: string };

function vocabControl(vocab: Vocabulary, { name, value, op }: FilterValue): SafeHtml {
  if (op === 'in') {
    return selectField('Value', name, vocabOptions(vocab), value.split(','), undefined, true);
  }
  return selectField('Value', name, vocabOptions(vocab, value), value, 'Choose');
}

/**
 * The value control for a filter: a choice list for a vocabulary field, the user list for a
 * user field, otherwise free text. The choice shows once the field is chosen and Preview pressed.
 */
function filterValue(filter: ReportFilter | undefined, index: number): FilterValue {
  return { name: `f${index}value`, value: filter?.value ?? '', op: filter?.op ?? 'eq' };
}

/** The choice list for a filter on a field with fixed choices, or null when it takes free text. */
function choiceControl(db: DatabaseSync, field: BuilderField | undefined, current: FilterValue) {
  const single = SINGLE_VALUE_OPERATORS.includes(current.op);
  const names = single && field ? nameChoices(db, field.key) : null;
  if (names) {
    return selectField('Value', current.name, names, current.value, 'Choose');
  }
  if (field?.vocab && (single || current.op === 'in')) {
    return vocabControl(field.vocab, current);
  }
  return null;
}

function valueControl(db: DatabaseSync, field: BuilderField | undefined, current: FilterValue) {
  if (current.op === 'relative') {
    return selectField('Value', current.name, RELATIVE_OPTIONS, current.value, 'Choose');
  }
  const choice = choiceControl(db, field, current);
  if (choice) {
    return choice;
  }
  return SINGLE_VALUE_OPERATORS.includes(current.op) && field?.type === 'user'
    ? userControl(db, current)
    : textField('Value', current.name, current.value, { max: 500 });
}

/**
 * A plain select, not the name-typing picker: this is a GET form, which sends ids only. Past
 * USER_LIST_LIMIT users it is a text box that takes a name, an email or @me, matched on submit.
 */
function userControl(db: DatabaseSync, { name, value }: FilterValue): SafeHtml {
  if (userCount(db) > USER_LIST_LIMIT) {
    const shown = value === ME ? ME : emailOf(db, value);
    return textField('Value (name, email or @me)', name, shown, { max: 500 });
  }
  const users: Option[] = [[ME, ME_LABEL], ...userOptions(db)];
  return selectField('Value', name, users, value, 'Choose a user');
}

function filterRows(
  db: DatabaseSync,
  object: BuilderObject,
  definition: BuilderDefinition,
): SafeHtml[] {
  const fields = fieldOptions(object);
  return Array.from({ length: MAX_FILTERS }, (_unused, index) => {
    const filter = definition.filters[index];
    const field = object.fields.find((item) => item.key === filter?.field);
    return html`<div class="builder-filter">
      ${selectField('Filter', `f${index}field`, fields, filter?.field ?? '', 'No filter')}
      ${selectField('Operator', `f${index}op`, OPERATOR_OPTIONS, filter?.op ?? 'eq')}
      ${valueControl(db, field, filterValue(filter, index))}
      ${textField('And (between)', `f${index}value2`, filter?.value2 ?? '', { max: 100 })}
    </div>`;
  });
}

function builderForm(
  db: DatabaseSync,
  definition: BuilderDefinition,
  object: BuilderObject,
  savedId: string,
) {
  const objects: Option[] = BUILDER_OBJECTS.map((item) => [item.key, item.label] as const);
  const fields = fieldOptions(object);
  const groups = groupOptions(object);
  const sorts: Option[] = [[COUNT_SORT, 'Count (grouped)'], ...fields];
  return html`<form class="builder-form" method="get" action="/reports/builder">
    ${savedId ? html`<input type="hidden" name="saved" value="${savedId}" />` : ''}
    <input type="hidden" name="from_object" value="${definition.object}" />
    <div class="builder-row">
      ${selectField('Report on', 'object', objects, definition.object)}
      ${selectField('Group by', 'group', groups, definition.groupBy ?? '', 'No grouping')}
      ${selectField('Then by', 'group2', groups, definition.groupBy2 ?? '', 'No second grouping')}
      ${selectField('Sort by', 'sort', sorts, definition.sort?.field ?? '', 'Default order')}
      ${selectField(
        'Direction',
        'dir',
        [
          ['asc', 'Ascending'],
          ['desc', 'Descending'],
        ],
        definition.sort?.direction ?? 'asc',
      )}
      ${textField('Row limit', 'limit', definition.limit, { max: 4, type: 'number' })}
    </div>
    ${columnBoxes(object, definition.columns)} ${filterRows(db, object, definition)}
    <p class="sub">
      Choosing a different object? Press Change object: it clears the columns, filters and grouping,
      which belong to the old object. Choices for a filter appear after you pick its field and press
      Preview.
    </p>
    <div class="actions">
      <button type="submit">Preview</button>
      <button type="submit" name="action" value="change_object" class="secondary">
        Change object
      </button>
    </div>
  </form>`;
}

function noticeList(notices: string[]): SafeHtml {
  return html`<ul class="builder-notices">
    ${notices.map((notice) => html`<li>${notice}</li>`)}
  </ul>`;
}

function definitionInput(definition: BuilderDefinition): SafeHtml {
  return html`<input type="hidden" name="definition" value="${JSON.stringify(definition)}" />`;
}

function saveForms(definition: BuilderDefinition, actor: Actor, saved: SavedReport | null) {
  const hidden = definitionInput(definition);
  if (saved && mayChange(actor, saved)) {
    const base = `/reports/saved/${encodeURIComponent(saved.id)}`;
    const update = postForm(
      `${base}/update`,
      'Save changes',
      [
        textField('Name', 'name', saved.name, { max: 120, required: true }),
        checkboxField('Shared with all staff', 'shared', saved.shared),
        hidden,
      ],
      saved.version,
    );
    const archive = postForm(`${base}/archive`, 'Archive report', [], saved.version);
    return html`${update}${archive}`;
  }
  return postForm('/reports/saved', 'Save report', [
    textField('Name', 'name', '', { max: 120, required: true }),
    checkboxField('Shared with all staff', 'shared', false),
    hidden,
  ]);
}

/** The builder: its GET form, a preview of the current definition and the save form. */
export function builderPage(
  db: DatabaseSync,
  definition: BuilderDefinition,
  preview: Section | null,
  actor: Actor,
  saved: SavedReport | null,
  notices: string[] = [],
): SafeHtml {
  const object = resolveObject(db, definition.object) ?? BUILDER_OBJECTS[0];
  if (!object) {
    throw new Error('No builder objects');
  }
  const header = pageHeader(
    saved ? `Edit ${saved.name}` : 'Report builder',
    'Choose an object, columns, up to three filters and up to two groupings.',
    html`<a href="/reports">All reports</a>`,
  );
  return layout(
    'Report builder',
    html`${header}${card('Definition', builderForm(db, definition, object, saved?.id ?? ''))}
    ${card('Preview', preview ? sectionTable(preview, object.key !== 'loans') : noticeList(notices))}
    ${card(saved ? 'Saved report' : 'Save this report', saveForms(definition, actor, saved))}`,
  );
}

/**
 * A saved report run: its table, a CSV link and, for the owner and admins, an edit link. Money is
 * whole dollars, except on loans, whose balances keep their cents.
 */
export function savedReportPage(report: SavedReport, section: Section, actor: Actor): SafeHtml {
  const base = `/reports/saved/${encodeURIComponent(report.id)}`;
  const editQuery = definitionQuery(report.definition);
  editQuery.set('saved', report.id);
  const actions = html`${csvButton(`${base}.csv`)}
  ${
    mayChange(actor, report)
      ? html`<a class="button small" href="/reports/builder?${editQuery.toString()}">Edit</a>`
      : ''
  }`;
  const object = BUILDER_OBJECTS.find((item) => item.key === report.definition.object);
  const subtitle = `${object?.label ?? ''} · ${report.shared ? 'Shared' : 'Private'} · ${report.ownerName}`;
  return layout(
    recordTitle('Report', report.name),
    html`${breadcrumb('Reports', '/reports', report.name)}
    ${pageHeader(report.name, subtitle, actions)}
    ${card(report.name, sectionTable(section, report.definition.object !== 'loans'))}`,
  );
}

/** The "Saved reports" card on the reports index. */
export function savedListCard(reports: SavedReport[], actor: Actor): SafeHtml {
  const items = reports.map(
    (report) =>
      html`<li>
        <a class="report-link" href="/reports/saved/${encodeURIComponent(report.id)}"
          >${report.name}</a
        >
        <div class="sub">
          ${report.shared ? 'Shared' : 'Private'} ·
          ${report.ownerId === actor.id ? 'Mine' : report.ownerName}
        </div>
      </li>`,
  );
  const empty = html`<p class="sub">No saved reports yet.</p>`;
  const list =
    items.length > 0
      ? html`<ul class="report-list">
          ${items}
        </ul>`
      : empty;
  return card(
    'Saved reports',
    html`${list}
      <p class="card-link">
        <a class="button primary small" href="/reports/builder">New report</a>
      </p>`,
  );
}

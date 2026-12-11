import { icon } from '../icons.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { currentPagePath, submittedForm } from '../form-state.ts';
import { formatCents } from '../../money.ts';
import { parseExpectedVersion } from '../forms.ts';
import { SafeHtml, csrfField, html } from '../html.ts';
import type { RouteResult } from '../router.ts';
import type { Vocabulary } from '../../domain/vocab.ts';
import { pickerChoices } from '../../domain/choices.ts';
import { drawPicker, pickerOptions } from './picker.ts';
import type { PickerOptions } from './picker.ts';

export type Option = readonly [value: string, label: string];
type TextOptions = { required?: boolean; type?: string; max: number };

/** A field that can draw itself again with the values a failed POST submitted. */
export class FieldHtml extends SafeHtml {
  readonly name: string;
  readonly label: string;
  readonly redraw: (posted: URLSearchParams) => SafeHtml;

  constructor(
    name: string,
    label: string,
    draw: (posted?: URLSearchParams) => SafeHtml,
    secret = false,
  ) {
    super(draw().value);
    this.name = name;
    this.label = label;
    this.redraw = secret ? () => draw() : draw;
  }
}

export function textField(
  label: string,
  name: string,
  value: unknown = '',
  options: TextOptions,
): SafeHtml {
  const draw = (posted?: URLSearchParams) =>
    html`<label
      >${label}
      <input
        name="${name}"
        type="${options.type ?? 'text'}"
        value="${posted ? (posted.get(name) ?? '') : (value ?? '')}"
        maxlength="${options.max}"
        ${options.required ? 'required' : ''}
    /></label>`;
  return new FieldHtml(name, label, draw, options.type === 'password');
}

export function dateField(label: string, name: string, value?: unknown, required = false) {
  return textField(label, name, value, { type: 'date', required, max: 10 });
}

export function moneyField(label: string, name: string, cents: number | null, required = false) {
  const value = cents === null ? '' : (cents / 100).toFixed(2);
  return textField(label, name, value, { required, max: 20 });
}

export function selectField(
  label: string,
  name: string,
  options: Option[],
  selected: unknown = '',
  blank?: string,
  multiple = false,
): SafeHtml {
  const picker = !multiple && (options as PickerOptions).picker;
  if (picker) {
    return new FieldHtml(name, label, drawPicker(label, name, options, selected, blank));
  }
  const draw = (posted?: URLSearchParams) => {
    const given = posted ? (multiple ? posted.getAll(name) : [posted.get(name) ?? '']) : selected;
    const chosen = new Set([given].flat().map(String));
    const rows = options.map(
      ([value, text]) =>
        html`<option value="${value}" ${chosen.has(value) ? 'selected' : ''}>${text}</option>`,
    );
    const empty = blank === undefined ? '' : html`<option value="">${blank}</option>`;
    return html`<label
      >${label}
      <select name="${name}" ${multiple ? 'multiple' : ''}>
        ${empty}${rows}
      </select></label
    >`;
  };
  return new FieldHtml(name, label, draw);
}

export function checkboxField(
  label: string,
  name: string,
  checked: boolean,
  required = false,
): SafeHtml {
  const draw = (posted?: URLSearchParams) =>
    html`<label
      ><input
        type="checkbox"
        name="${name}"
        ${(posted ? posted.has(name) : checked) ? 'checked' : ''}
        ${required ? 'required' : ''}
      />
      ${label}</label
    >`;
  return new FieldHtml(name, label, draw);
}

/** Redraws `fields` with the submitted values when `action` is the form that just failed. */
function redrawSubmitted(action: string, fields: SafeHtml[]) {
  const failed = submittedForm(action);
  const values = failed?.values;
  for (const field of fields) {
    if (failed && field instanceof FieldHtml) {
      failed.labels.set(field.name, field.label);
    }
  }
  const drawn = fields.map((field) =>
    values && field instanceof FieldHtml ? field.redraw(values) : field,
  );
  return { fields: drawn, values, stale: failed?.stale === true };
}

/**
 * A POST form with a fresh idempotency key and, when editing, the row version. `_form` names the form
 * and `_page` the page it sits on, so a failed POST can re-render that page with this form's values.
 */
export function formParts(action: string, fields: SafeHtml[], version?: number) {
  const redrawn = redrawSubmitted(action, fields);
  const submitted = redrawn.stale
    ? undefined
    : parseExpectedVersion(redrawn.values?.get('expectedVersion') ?? null);
  const current = Number.isInteger(submitted) ? submitted : version;
  const expected =
    version === undefined
      ? ''
      : html`<input type="hidden" name="expectedVersion" value="${current}" />`;
  const hidden = html`${csrfField()}
    <input type="hidden" name="_form" value="${action}" />
    <input type="hidden" name="_page" value="${currentPagePath() ?? ''}" />
    <input type="hidden" name="idempotencyKey" value="${randomUUID()}" />
    ${expected}`;
  return { hidden, fields: redrawn.fields };
}

export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'danger';
export type FormOptions = {
  /** Defaults from the label: New, Save, Create, Log, Add and Open are primary; Archive, Remove, End role, Close, Deactivate and Disconnect are danger; anything else is secondary. */
  variant?: ButtonVariant;
  /** The 32px button for tables, boards and card headers. Danger buttons are small by default. */
  small?: boolean;
  /** Ask "Are you sure?" first. Default for Archive, Remove, End role and Disconnect. */
  confirm?: boolean;
  /** Post as `multipart/form-data`, for a form with a file field. */
  multipart?: boolean;
};

const PRIMARY_LABEL = /^(New|Save|Create|Log|Add|Open)\b/;
const DANGER_LABEL = /^(Archive|Remove|End role|Close|Deactivate|Disconnect)\b/;
const CONFIRM_LABEL = /^(Archive|Remove|End role|Disconnect)\b/;

function labelVariant(label: string): ButtonVariant {
  if (PRIMARY_LABEL.test(label)) {
    return 'primary';
  }
  return DANGER_LABEL.test(label) ? 'danger' : 'secondary';
}

/** The class attribute for a button: secondary is the bare button, so it gets none. */
export function buttonClasses(variant: ButtonVariant, small: boolean): string {
  return [variant === 'secondary' ? '' : variant, small ? 'small' : ''].filter(Boolean).join(' ');
}

/** Query parameters that pick a view, not a filter: they survive Clear and do not count as set. */
const VIEW_PARAMS = ['tab', 'page', 'add'];

/** The Filter button, and a Clear link once the page was reached with any filter in its query. */
export function filterActions(): SafeHtml {
  const page = new URL(currentPagePath() ?? '/', 'http://local');
  const active = [...page.searchParams].some(
    ([name, value]) => value !== '' && !VIEW_PARAMS.includes(name),
  );
  const keep = new URLSearchParams(
    [...page.searchParams].filter(([name]) => name === 'tab' || name === 'pipeline'),
  );
  const href = keep.size > 0 ? `${page.pathname}?${keep.toString()}` : page.pathname;
  const clear = active ? html`<a class="button tertiary small" href="${href}">Clear</a>` : '';
  return html`<div class="filter-actions"><button type="submit">Filter</button>${clear}</div>`;
}

function resolveButton(label: string, options: FormOptions) {
  const variant = options.variant ?? labelVariant(label);
  return {
    classes: buttonClasses(variant, options.small ?? variant === 'danger'),
    confirm: options.confirm ?? (variant === 'danger' && CONFIRM_LABEL.test(label)),
  };
}

export function postForm(
  action: string,
  button: string,
  fields: SafeHtml[],
  version?: number,
  options: FormOptions = {},
): SafeHtml {
  const parts = formParts(action, fields, version);
  const grid = fields.length >= 4 && fields.every((field) => field instanceof FieldHtml);
  const { classes, confirm } = resolveButton(button, options);
  const label = confirm ? `Yes, ${button.charAt(0).toLowerCase()}${button.slice(1)}` : button;
  const encoding = options.multipart ? html`enctype="multipart/form-data"` : '';
  const form = html`<form
    method="post"
    action="${action}"
    ${encoding}
    ${grid ? html`class="field-grid"` : ''}
  >
    ${parts.hidden} ${parts.fields}
    <div class="actions">
      <button type="submit" ${classes ? html`class="${classes}"` : ''}>${label}</button>
    </div>
  </form>`;
  if (!confirm) {
    return form;
  }
  return html`<details class="confirm">
    <summary class="button ${classes}">${button}</summary>
    <div class="confirm-body">
      <p>Are you sure?</p>
      ${form}
    </div>
  </details>`;
}

/** Turns a list of plain values into select options. */
export function plain(values: readonly string[]): Option[] {
  return values.map((value) => [value, value] as const);
}

function optionRows(db: DatabaseSync, sql: string): Option[] {
  const rows = db.prepare(sql).all() as { id: string; label: string }[];
  return rows.map((row) => [row.id, row.label] as const);
}

/** Companies not archived, by name; drawn as a picker by `selectField`. */
export function companyOptions(db: DatabaseSync): Option[] {
  return pickerOptions(db, 'company');
}

/** Contacts not archived, by name; drawn as a picker by `selectField`. */
export function contactOptions(db: DatabaseSync): Option[] {
  return pickerOptions(db, 'contact');
}

/** Active referral sources, by name; drawn as a picker by `selectField`. */
export function referralSourceOptions(db: DatabaseSync): Option[] {
  return pickerOptions(db, 'referral');
}

/** Every unarchived stage, labelled "Pipeline: Stage", in pipeline and stage order. */
export function stageOptions(db: DatabaseSync): Option[] {
  return optionRows(
    db,
    `SELECT s.id, p.name || ': ' || s.name AS label
     FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
     WHERE s.archived = 0 AND p.archived = 0 ORDER BY p.position, s.position`,
  );
}

/** A vocabulary from src/domain/vocab.ts as select options. */
export function vocabOptions(vocabulary: Vocabulary, current?: string | null): Option[] {
  return pickerChoices(vocabulary, current).map(([value, label]) => [value, label] as const);
}

export function textAreaField(
  label: string,
  name: string,
  value: unknown = '',
  max = 2000,
  rows = 2,
) {
  const draw = (posted?: URLSearchParams) =>
    html`<label
      >${label}
      <textarea name="${name}" maxlength="${max}" rows="${rows}">
${posted ? (posted.get(name) ?? '') : (value ?? '')}</textarea>
    </label>`;
  return new FieldHtml(name, label, draw);
}

/** Users who are not disabled, by name; drawn as a picker by `selectField`. */
export function userOptions(db: DatabaseSync): Option[] {
  return pickerOptions(db, 'user');
}

/**
 * A table of ready-made `<tr>` rows, or the empty text when there are none. `numericColumns` are
 * 1-based column positions to right-align with tabular figures (up to column 8), header and cells alike.
 */
export function table(
  headers: string[],
  rows: SafeHtml[],
  emptyText: string,
  numericColumns: readonly number[] = [],
): SafeHtml {
  if (!rows.length) {
    return html`<div class="table-empty">
      <span class="empty-symbol">${icon('archive')}</span>
      <p>${emptyText}</p>
    </div>`;
  }
  const head = headers.map((header) => html`<th scope="col">${header}</th>`);
  const marks = numericColumns.map((column) => `num-${column}`).join(' ');
  return html`<table class="${marks}">
    <thead>
      <tr>
        ${head}
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>`;
}

/** The reason and confirm form every "withdraw" button shares. */
export function withdrawForm(action: string, confirmLabel: string): SafeHtml {
  return postForm(action, 'Withdraw', [
    textField('Reason', 'reason', '', { required: true, max: 500 }),
    checkboxField(confirmLabel, 'confirm', false, true),
  ]);
}

/** "Withdrawn 2026-01-02: reason", or the text for a row that is still active. */
export function withdrawnStatus(
  withdrawnAt: string | null,
  reason: string | null,
  active: string,
): SafeHtml | string {
  return withdrawnAt ? html`Withdrawn ${withdrawnAt.slice(0, 10)}: ${reason}` : active;
}

/** One CSV cell: quoted per RFC 4180. Numbers are written as is; text that could run as a formula is defanged with `'`. */
export function csvCell(value: string | number | null): string {
  if (typeof value === 'number') {
    return String(value);
  }
  const text = value ?? '';
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A CSV download. The first row is the header. */
export function csvResult(
  filename: string,
  rows: Array<Array<string | number | null>>,
): RouteResult {
  return {
    status: 200,
    rowCount: Math.max(rows.length - 1, 0),
    type: 'text/csv; charset=utf-8',
    body: rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
    headers: {
      'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  };
}

/** A money table cell: a muted dash for zero, the danger color below zero, else the amount. */
export function moneyCell(cents: number): SafeHtml {
  if (cents === 0) {
    return html`<span class="zero">—</span>`;
  }
  return cents < 0
    ? html`<span class="over">${formatCents(cents)}</span>`
    : html`${formatCents(cents)}`;
}

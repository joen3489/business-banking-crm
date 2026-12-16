import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { errorNote, fieldErrorFor } from '../field-errors.ts';
import type { FieldError } from '../field-errors.ts';
import { currentPagePath, submittedForm } from '../form-state.ts';
import type { FormState } from '../form-state.ts';
import { formatWholeDollars } from '../../money.ts';
import { parseExpectedVersion } from '../forms.ts';
import { SafeHtml, csrfField, html } from '../html.ts';
export { table } from './table.ts';
export { csvCell, csvResult } from './csv.ts';
import { activeFilterCount } from './layout-widgets.ts';
import type { Vocabulary } from '../../domain/vocab.ts';
import { pickerChoices } from '../../domain/choices.ts';
import { hintFor } from './field-hints.ts';
import { drawPicker, pickerOptions } from './picker.ts';
import type { PickerOptions } from './picker.ts';
import { dayTag } from './when.ts';

export type Option = readonly [value: string, label: string];
type TextOptions = {
  required?: boolean;
  type?: string;
  max: number;
  inputmode?: string;
  autocomplete?: string;
};

/** A field that can draw itself again with the values a failed POST submitted. */
export class FieldHtml extends SafeHtml {
  readonly name: string;
  readonly label: string;
  readonly redraw: (posted: URLSearchParams, error?: FieldError) => SafeHtml;

  constructor(
    name: string,
    label: string,
    draw: (posted?: URLSearchParams, error?: FieldError) => SafeHtml,
    secret = false,
  ) {
    super(draw().value);
    this.name = name;
    this.label = label;
    this.redraw = secret ? () => draw() : draw;
  }
}

function keyboardAttributes(inputmode?: string, autocomplete?: string): SafeHtml {
  const mode = inputmode ? html`inputmode="${inputmode}"` : '';
  const fill = autocomplete ? html`autocomplete="${autocomplete}"` : '';
  return html`${mode} ${fill}`;
}

export function textField(
  label: string,
  name: string,
  value: unknown = '',
  options: TextOptions,
): SafeHtml {
  const hint = hintFor(name);
  const draw = (posted?: URLSearchParams, error?: FieldError) => {
    const { attributes, note } = errorNote(name, error);
    return html`<label
      >${label}${options.required ? ' (required)' : ''}
      <input
        name="${name}"
        type="${options.type ?? hint.type ?? 'text'}"
        ${keyboardAttributes(options.inputmode ?? hint.inputmode, options.autocomplete ?? hint.autocomplete)}
        value="${posted ? (posted.get(name) ?? '') : (value ?? '')}"
        maxlength="${options.max}"
        ${options.required ? 'required' : ''}
        ${attributes}
      />${note}</label
    >`;
  };
  return new FieldHtml(name, label, draw, options.type === 'password');
}

export function dateField(label: string, name: string, value?: unknown, required = false) {
  return textField(label, name, value, { type: 'date', required, max: 10 });
}

export function moneyField(label: string, name: string, cents: number | null, required = false) {
  const value = cents === null ? '' : (cents / 100).toFixed(2);
  return textField(label, name, value, { required, max: 20, inputmode: 'decimal' });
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
  const draw = (posted?: URLSearchParams, error?: FieldError) => {
    const { attributes, note } = errorNote(name, error);
    const given = posted ? (multiple ? posted.getAll(name) : [posted.get(name) ?? '']) : selected;
    const chosen = new Set([given].flat().map(String));
    const rows = options.map(
      ([value, text]) =>
        html`<option value="${value}" ${chosen.has(value) ? 'selected' : ''}>${text}</option>`,
    );
    const empty = blank === undefined ? '' : html`<option value="">${blank}</option>`;
    const control = html`<select name="${name}" ${multiple ? 'multiple' : ''} ${attributes}>
      ${empty}${rows}
    </select>`;
    return html`<label>${label} ${control}${note}</label>`;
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

/** Fields drawn inside a wrapper such as a fold; they are redrawn with the form like any other field. */
export class FieldGroup extends SafeHtml {
  readonly children: SafeHtml[];
  readonly wrap: (inner: SafeHtml[], failed: boolean) => SafeHtml;

  constructor(children: SafeHtml[], wrap: (inner: SafeHtml[], failed: boolean) => SafeHtml) {
    super(wrap(children, false).value);
    this.children = children;
    this.wrap = wrap;
  }
}

function redrawField(field: SafeHtml, failed: FormState): SafeHtml {
  if (field instanceof FieldGroup) {
    return field.wrap(
      field.children.map((child) => redrawField(child, failed)),
      true,
    );
  }
  if (!(field instanceof FieldHtml)) {
    return field;
  }
  failed.labels.set(field.name, field.label);
  return field.redraw(failed.values, fieldErrorFor(failed, field.name));
}

/** The labels of every field, so the error banner can name them, before any field draws its error. */
function registerLabels(fields: SafeHtml[], failed: FormState): void {
  for (const field of fields) {
    if (field instanceof FieldGroup) {
      registerLabels(field.children, failed);
    } else if (field instanceof FieldHtml) {
      failed.labels.set(field.name, field.label);
    }
  }
}

/** Redraws `fields` with the submitted values when `action` is the form that just failed. */
function redrawSubmitted(action: string, fields: SafeHtml[]) {
  const failed = submittedForm(action);
  if (!failed) {
    return { fields, values: undefined, stale: false };
  }
  registerLabels(fields, failed);
  const drawn = fields.map((field) => redrawField(field, failed));
  return { fields: drawn, values: failed.values, stale: failed.stale === true };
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
  /** What the confirmation says in place of "Are you sure?", such as what an archive affects. */
  confirmText?: string;
  /** Post as `multipart/form-data`, for a form with a file field. */
  multipart?: boolean;
  /** Lay the fields out in two columns even when the form holds headings or notes between them. */
  grid?: boolean;
  /** The button's spoken name when its visible text is shorter, e.g. "Next stage ›". */
  ariaLabel?: string;
  /** A second submit button drawn after the first, such as "Save and scan another". */
  extraButton?: SafeHtml;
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

/** The Filter button, and a Clear link once the page was reached with any filter in its query. */
export function filterActions(): SafeHtml {
  const page = new URL(currentPagePath() ?? '/', 'http://local');
  const active = activeFilterCount() > 0;
  const keep = new URLSearchParams(
    [...page.searchParams].filter(([name]) => name === 'tab' || name === 'pipeline'),
  );
  const href = keep.size > 0 ? `${page.pathname}?${keep.toString()}` : page.pathname;
  const clear = active ? html`<a class="button tertiary small" href="${href}">Clear</a>` : '';
  const order = ['sort', 'dir'].filter((name) => page.searchParams.has(name));
  const keepOrder = order.map(
    (name) => html`<input type="hidden" name="${name}" value="${page.searchParams.get(name)}" />`,
  );
  return html`<div class="filter-actions">
    ${keepOrder}<button type="submit">Filter</button>${clear}
  </div>`;
}

function resolveButton(label: string, options: FormOptions) {
  const variant = options.variant ?? labelVariant(label);
  return {
    classes: buttonClasses(variant, options.small ?? variant === 'danger'),
    confirm: options.confirm ?? (variant === 'danger' && CONFIRM_LABEL.test(label)),
    extra: options.extraButton ?? '',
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
  const grid =
    options.grid === true ||
    (fields.length >= 4 && fields.every((field) => field instanceof FieldHtml));
  const { classes, confirm, extra } = resolveButton(button, options);
  const label = confirm ? `Yes, ${button.charAt(0).toLowerCase()}${button.slice(1)}` : button;
  const attributes = html`${classes ? html`class="${classes}"` : ''}${options.ariaLabel ? html` aria-label="${options.ariaLabel}"` : ''}`;
  const encoding = options.multipart ? html`enctype="multipart/form-data"` : '';
  const form = html`<form
    method="post"
    action="${action}"
    ${encoding}
    ${grid ? html`class="field-grid"` : ''}
  >
    ${parts.hidden} ${parts.fields}
    <div class="actions">
      <button type="submit" ${attributes}>${label}</button>
      ${extra}
    </div>
  </form>`;
  return confirm ? confirmed(form, button, classes, options.confirmText) : form;
}

/** The form behind a "Are you sure?" step, or a sentence saying what the action affects. */
function confirmed(form: SafeHtml, button: string, classes: string, text?: string): SafeHtml {
  return html`<details class="confirm">
    <summary class="button ${classes}">${button}</summary>
    <div class="confirm-body">
      <p>${text ?? 'Are you sure?'}</p>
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
  const draw = (posted?: URLSearchParams, error?: FieldError) => {
    const { attributes, note } = errorNote(name, error);
    return html`<label
      >${label}
      <textarea name="${name}" maxlength="${max}" rows="${rows}" ${attributes}>
${posted ? (posted.get(name) ?? '') : (value ?? '')}</textarea
      >${note}
    </label>`;
  };
  return new FieldHtml(name, label, draw);
}

/** Users who are not disabled, by name; drawn as a picker by `selectField`. */
export function userOptions(db: DatabaseSync): Option[] {
  return pickerOptions(db, 'user');
}

/** The reason and confirm form every "withdraw" button shares. */
export function withdrawForm(action: string, confirmLabel: string): SafeHtml {
  return postForm(action, 'Withdraw', [
    textField('Reason', 'reason', '', { required: true, max: 500 }),
    checkboxField(confirmLabel, 'confirm', false, true),
  ]);
}

/** "Withdrawn Jan 2, 2026: reason", or the text for a row that is still active. */
export function withdrawnStatus(
  withdrawnAt: string | null,
  reason: string | null,
  active: string,
): SafeHtml | string {
  return withdrawnAt ? html`Withdrawn ${dayTag(withdrawnAt)}: ${reason}` : active;
}

/** A money table cell: a muted dash for zero, the danger color below zero, else the amount. */
export function moneyCell(cents: number): SafeHtml {
  if (cents === 0) {
    return html`<span class="zero">—</span>`;
  }
  return cents < 0
    ? html`<span class="over">${formatWholeDollars(cents)}</span>`
    : html`${formatWholeDollars(cents)}`;
}

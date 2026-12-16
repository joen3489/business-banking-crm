import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../../errors.ts';
import { currentPagePath } from '../form-state.ts';
import { errorNote } from '../field-errors.ts';
import type { FieldError } from '../field-errors.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { likePattern } from './filters.ts';
import type { Option } from './widgets.ts';

type KindSpec = { table: string; column: string; active: string; noun: string };

const KINDS = {
  company: {
    table: 'companies',
    column: 'legal_name',
    active: 'archived_at IS NULL',
    noun: 'company',
  },
  contact: {
    table: 'contacts',
    column: 'display_name',
    active: 'archived_at IS NULL',
    noun: 'contact',
  },
  user: {
    table: 'users',
    column: 'display_name',
    active: "status <> 'disabled'",
    noun: 'user',
  },
  referral: {
    table: 'referral_sources',
    column: 'name',
    active: 'active = 1',
    noun: 'referral source',
  },
} as const satisfies Record<string, KindSpec>;

export type PickerKind = keyof typeof KINDS;

/** Up to this many choices, a picker is a text box with suggestions; beyond it, search then choose. */
export const SMALL_PICKER = 200;
const FIND_LIMIT = 50;

export type Picker = {
  kind: PickerKind;
  total: number;
  /** Active records whose name contains `term`, one more than the limit when there are more. */
  matches: (term: string) => Option[];
  /** The name of a record by id, active or not. */
  labelOf: (id: string) => string | undefined;
};

/** Select options that also know how to be drawn as a picker. Large sets carry no options of their own. */
export type PickerOptions = Option[] & { picker?: Picker };

type Row = { id: string; label: string };

function toOptions(rows: Row[]): Option[] {
  return rows.map((row) => [row.id, row.label] as const);
}

export function pickerOptions(db: DatabaseSync, kind: PickerKind): PickerOptions {
  const spec: KindSpec = KINDS[kind];
  const select = `SELECT id, ${spec.column} AS label FROM ${spec.table}`;
  const order = 'ORDER BY label COLLATE NOCASE, id';
  const count = db
    .prepare(`SELECT count(*) AS n FROM ${spec.table} WHERE ${spec.active}`)
    .get() as {
    n: number;
  };
  const all =
    count.n <= SMALL_PICKER
      ? toOptions(db.prepare(`${select} WHERE ${spec.active} ${order}`).all() as Row[])
      : [];
  const picker: Picker = {
    kind,
    total: count.n,
    matches: (term) =>
      toOptions(
        db
          .prepare(
            `${select} WHERE ${spec.active} AND lower(${spec.column}) LIKE ? ESCAPE '\\'
             ${order} LIMIT ${FIND_LIMIT + 1}`,
          )
          .all(likePattern(term.toLowerCase())) as Row[],
      ),
    labelOf: (id) => (db.prepare(`${select} WHERE id = ?`).get(id) as Row | undefined)?.label,
  };
  return Object.assign(all, { picker });
}

/** What the suggestion list shows: the name, with a short id when two records share it. */
function displayLabels(options: Option[]): Map<string, string> {
  const seen = new Map<string, number>();
  for (const [, label] of options) {
    seen.set(label.toLowerCase(), (seen.get(label.toLowerCase()) ?? 0) + 1);
  }
  return new Map(
    options.map(([id, label]) => [
      id,
      (seen.get(label.toLowerCase()) ?? 0) > 1 ? `${label} (${id.slice(0, 8)})` : label,
    ]),
  );
}

type Drawing = {
  label: string;
  name: string;
  picker: Picker;
  options: Option[];
  required: boolean;
  blank: string | undefined;
  raw: string;
  posted: URLSearchParams | undefined;
};

let listCounter = 0;

function suggestions(drawing: Drawing): SafeHtml {
  const { name, picker, options, raw, required, blank } = drawing;
  const labels = displayLabels(options);
  const shown = labels.get(raw) ?? picker.labelOf(raw) ?? raw;
  const listId = `suggest-${name}-${++listCounter}`;
  const placeholder = blank ?? 'Type to search';
  return html`<label
      >${drawing.label}
      <input
        name="${name}"
        list="${listId}"
        value="${shown}"
        placeholder="${placeholder}"
        autocomplete="off"
        maxlength="200"
        ${required ? 'required' : ''}
    /></label>
    <datalist id="${listId}">
      ${[...labels.values()].map((value) => html`<option value="${value}"></option>`)}
    </datalist>`;
}

function findNote(drawing: Drawing, term: string, found: Option[]): SafeHtml | string {
  const noun = KINDS[drawing.picker.kind].noun;
  if (!term) {
    return html`<p class="muted picker-note">Type part of a name and press Find.</p>`;
  }
  if (found.length === 0) {
    return html`<p class="muted picker-note">No ${noun} matches “${term}”.</p>`;
  }
  return found.length > FIND_LIMIT
    ? html`<p class="muted picker-note">
        Showing the first ${FIND_LIMIT} matches. Type more to narrow them.
      </p>`
    : '';
}

function search(drawing: Drawing): SafeHtml {
  const { name, picker, raw, required, blank, posted } = drawing;
  const term = (posted?.get(`${name}__q`) ?? '').trim();
  const found = term ? picker.matches(term) : [];
  const chosen = picker.labelOf(raw);
  const rest = found.filter(([id]) => id !== raw).slice(0, FIND_LIMIT);
  const choices: Option[] = [...(chosen === undefined ? [] : [[raw, chosen] as const]), ...rest];
  const listSize = choices.length > 1 ? Math.min(choices.length + 1, 6) : 1;
  const path = new URL(currentPagePath() ?? '/', 'http://local').pathname;
  const noun = KINDS[picker.kind].noun;
  return html`<fieldset class="picker">
    <legend>${drawing.label}</legend>
    <div class="picker-find">
      <label
        >Search ${noun} names
        <input type="search" name="${name}__q" value="${term}" maxlength="100" />
      </label>
      <button
        type="submit"
        class="small"
        formmethod="get"
        formaction="${path}"
        formnovalidate
        name="_find"
        value="${name}"
      >
        Find
      </button>
    </div>
    <label
      >Matches
      <select name="${name}" size="${listSize}" ${required ? 'required' : ''}>
        <option value="">${blank ?? `Choose a ${noun}`}</option>
        ${choices.map(
          ([id, text]) =>
            html`<option value="${id}" ${id === raw ? 'selected' : ''}>${text}</option>`,
        )}
      </select></label
    >
    ${findNote(drawing, term, found)}
  </fieldset>`;
}

/** Draws a picker field: suggestions for a small set, search-then-choose for a large one. */
export function drawPicker(
  label: string,
  name: string,
  options: PickerOptions,
  selected: unknown,
  blank: string | undefined,
): (posted?: URLSearchParams, error?: FieldError) => SafeHtml {
  const picker = options.picker;
  return (posted, error) => {
    if (!picker) {
      return html``;
    }
    const raw = posted ? (posted.get(name) ?? '') : String(selected ?? '');
    const drawing: Drawing = {
      label,
      name,
      picker,
      options,
      required: blank === undefined,
      blank,
      raw,
      posted,
    };
    const body = picker.total <= SMALL_PICKER ? suggestions(drawing) : search(drawing);
    // A refused form names the problem beside the picker too, not only in the banner.
    const { note } = errorNote(name, error);
    return html`${body}${note}<input
        type="hidden"
        name="_picker"
        value="${name}:${picker.kind}"
      />`;
  };
}

function findIds(db: DatabaseSync, spec: KindSpec, name: string, idStart: string): string[] {
  const exact = `lower(${spec.column}) = lower(?) AND id LIKE ?`;
  const query = (extra: string) =>
    db
      .prepare(`SELECT id FROM ${spec.table} WHERE ${exact} ${extra} LIMIT 2`)
      .all(name, `${idStart}%`)
      .map((row) => String(row.id));
  const active = query(`AND ${spec.active}`);
  return active.length > 0 ? active : query('');
}

function resolveName(db: DatabaseSync, spec: KindSpec, typed: string): string {
  if (db.prepare(`SELECT 1 FROM ${spec.table} WHERE id = ?`).get(typed)) {
    return typed;
  }
  const suffixed = /^(.*) \(([0-9a-f]{8})\)$/.exec(typed);
  const byShortId = suffixed ? findIds(db, spec, suffixed[1] ?? '', suffixed[2] ?? '') : [];
  const ids = byShortId.length === 1 ? byShortId : findIds(db, spec, typed, '');
  if (ids.length === 1 && ids[0]) {
    return ids[0];
  }
  const problem =
    ids.length === 0 ? `No ${spec.noun} is named` : `More than one ${spec.noun} is named`;
  throw new AppError(400, `${problem} “${typed}”. Choose one from the list.`);
}

/**
 * Turns what a picker posted into an id, in place. The value is already an id, or a name that
 * matches exactly one record; anything else is a plain 400 asking the user to choose.
 */
export function resolvePickers(db: DatabaseSync, form: URLSearchParams): void {
  for (const entry of form.getAll('_picker')) {
    const [field, kind] = entry.split(':');
    if (!field || !kind || !Object.hasOwn(KINDS, kind)) {
      continue;
    }
    const typed = (form.get(field) ?? '').trim() || (form.get(`${field}__q`) ?? '').trim();
    form.set(field, typed ? resolveName(db, KINDS[kind as PickerKind], typed) : '');
  }
}

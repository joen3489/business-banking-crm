import { COLUMNS_PARAM, LIST_COLUMNS, chosenKeys, shownKeys } from '../../domain/list-columns.ts';
import type { ColumnList } from '../../domain/list-columns.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { ListColumn } from './table.ts';
import { STANDARD_QUERY } from '../list-defaults.ts';

/** Address names that are never carried into the Columns form: paging and one-time notices. */
const NOT_CARRIED = new Set([COLUMNS_PARAM, 'page', 'viewDone', 'viewName', 'remember', 'pick']);

/** A column the chooser offers: built in, or a custom field the admin set up for this list. */
export type ColumnOffer = { key: string; label: string; usual: boolean };

/**
 * What the chooser offers on a list: the built-in columns except the name, then the custom fields
 * flagged "show in list" that apply, each one of the usual columns.
 */
export function columnOffers(list: ColumnList, custom: readonly ColumnOffer[]): ColumnOffer[] {
  const usual = shownKeys(list);
  const builtIn = LIST_COLUMNS[list]
    .filter((entry) => !entry.always)
    .map((entry) => ({ key: entry.key, label: entry.label, usual: usual.includes(entry.key) }));
  return [...builtIn, ...custom];
}

/**
 * The keys to draw: those the address chose that the list offers now, else the usual ones. A
 * custom column whose field no longer applies (archived, or limited to another pipeline) drops out.
 */
export function columnKeys(
  list: ColumnList,
  params: URLSearchParams,
  offers: readonly ColumnOffer[],
): string[] {
  const offered = new Set(offers.map((offer) => offer.key));
  const chosen = chosenKeys(list, params.getAll(COLUMNS_PARAM)).filter((key) => offered.has(key));
  return chosen.length ? chosen : offers.filter((offer) => offer.usual).map((offer) => offer.key);
}

/** Whether the address chose columns (so a CSV download lists exactly those). */
export function columnsChosen(list: ColumnList, params: URLSearchParams): boolean {
  return chosenKeys(list, params.getAll(COLUMNS_PARAM)).length > 0;
}

/** A list's custom-field columns (fields flagged "show in list") as chooser offers, on by default. */
export function customOffers<Row>(columns: readonly ListColumn<Row>[]): ColumnOffer[] {
  return columns.map((entry) => ({ key: entry.key, label: entry.heading, usual: true }));
}

/**
 * The folded "Columns" form above a list: one plain checkbox per column, sent with GET, so the
 * list redraws with those columns and keeps its filters. Saving the result is the view's job.
 */
export function columnChooser(
  path: string,
  params: URLSearchParams,
  offers: readonly ColumnOffer[],
  shown: readonly string[],
): SafeHtml {
  const carried = [...params].filter(([name]) => !NOT_CARRIED.has(name));
  const boxes = offers.map(
    (offer) =>
      html`<label class="column-choice"
        ><input
          type="checkbox"
          name="${COLUMNS_PARAM}"
          value="${offer.key}"
          ${shown.includes(offer.key) ? 'checked' : ''}
        />
        ${offer.label}</label
      >`,
  );
  return html`<details class="view-tool column-chooser">
    <summary>Columns</summary>
    <form method="get" action="${path}" class="column-form">
      ${carried.map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`)}
      <fieldset>
        <legend>Show these columns</legend>
        ${boxes}
      </fieldset>
      <p class="actions">
        <button type="submit">Show columns</button>
        <a href="${resetHref(path, carried)}">Usual columns</a>
      </p>
    </form>
  </details>`;
}

/** The list with its filters and the usual columns; with no filters, the Standard view itself. */
function resetHref(path: string, carried: Array<[string, string]>): string {
  const query = new URLSearchParams(carried).toString();
  return `${path}?${query || STANDARD_QUERY}`;
}

/** The address's column choice, to carry on a CSV link: empty or starting with "&". */
export function columnsQuery(params: URLSearchParams): string {
  const chosen = params.getAll(COLUMNS_PARAM).join(',');
  return chosen ? `&${new URLSearchParams({ [COLUMNS_PARAM]: chosen })}` : '';
}

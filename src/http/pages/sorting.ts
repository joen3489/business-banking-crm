import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

export type SortDir = 'asc' | 'desc';
export type SortState = { key: string; dir: SortDir };

/** One sort value per row. Empty values (null or blank text) always sort last. */
export type SortValue = string | number | null;

/**
 * The sort keys a list accepts, each with the way to read its value from a row. Sorting happens in
 * memory on rows the page already loaded under the viewer's sight, so a key is never part of SQL.
 */
export type SortColumns<Row> = Record<string, (row: Row) => SortValue>;

/** The result-notice parameters that only make sense on the page they were drawn for. */
export const NOTICE_PARAMS = ['moved', 'to', 'skipped', 'why', 'viewDone', 'viewName'];

/** The key and direction in the address, or the list's default when the key is not one of its own. */
export function readSort<Row>(
  params: URLSearchParams,
  columns: SortColumns<Row>,
  fallback: SortState,
): SortState {
  const key = params.get('sort') ?? '';
  if (!Object.hasOwn(columns, key)) {
    return fallback;
  }
  const dir = params.get('dir') ?? '';
  return { key, dir: dir === 'asc' || dir === 'desc' ? dir : 'asc' };
}

function isEmpty(value: SortValue): boolean {
  return value === null || value === '';
}

function compareValues(left: SortValue, right: SortValue): number {
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  return String(left).localeCompare(String(right), 'en', { sensitivity: 'base', numeric: true });
}

/** A sorted copy. The sort is stable, so rows that tie keep the list's own order. */
export function sortRows<Row>(rows: Row[], columns: SortColumns<Row>, sort: SortState): Row[] {
  const read = columns[sort.key];
  if (!read || !Object.hasOwn(columns, sort.key)) {
    return rows;
  }
  const sign = sort.dir === 'desc' ? -1 : 1;
  return [...rows].sort((left, right) => {
    const a = read(left);
    const b = read(right);
    if (isEmpty(a) || isEmpty(b)) {
      return Number(isEmpty(a)) - Number(isEmpty(b));
    }
    return sign * compareValues(a, b);
  });
}

/** Where a header link goes: the current filters, this key, and no page or result notice. */
export function sortHref(params: URLSearchParams, key: string, current: SortState): string {
  const query = new URLSearchParams(params);
  for (const name of ['page', ...NOTICE_PARAMS]) {
    query.delete(name);
  }
  query.set('sort', key);
  query.set('dir', current.key === key && current.dir === 'asc' ? 'desc' : 'asc');
  return `?${query.toString()}`;
}

export type TableSort = {
  current: SortState;
  params: URLSearchParams;
  /** The sort key of each header, in order; `undefined` for a header that does not sort. */
  keys: ReadonlyArray<string | undefined>;
};

/** The `aria-sort` value of a header cell: only the column in use says anything. */
export function ariaSortOf(sort: TableSort | undefined, index: number): string | undefined {
  const key = sort?.keys[index];
  if (!sort || key === undefined || key !== sort.current.key) {
    return undefined;
  }
  return sort.current.dir === 'asc' ? 'ascending' : 'descending';
}

/** A header's content: a link that sorts by its key, with an arrow on the column in use. */
export function sortHeader(label: string, sort: TableSort, index: number): SafeHtml | string {
  const key = sort.keys[index];
  if (key === undefined) {
    return label;
  }
  const active = ariaSortOf(sort, index);
  const arrow = active
    ? html` <span aria-hidden="true">${active === 'ascending' ? '▲' : '▼'}</span>`
    : '';
  return html`<a class="sort-link" href="${sortHref(sort.params, key, sort.current)}"
    >${label}${arrow}</a
  >`;
}

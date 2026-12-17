import { AppError } from '../errors.ts';
import { FILTER_PREFIX } from './custom-filters.ts';
import { COLUMNS_PARAM, columnsText, isColumnList } from './list-columns.ts';

export const VIEW_LISTS = ['deals', 'companies', 'contacts', 'loans', 'tasks'] as const;
export type ViewList = (typeof VIEW_LISTS)[number];

type Whitelist = { filters: readonly string[]; sorts: readonly string[] };

const DIRECTORY_FILTERS = ['q', 'owner', 'lifecycle', 'branch', 'days', 'archived', 'found'];

/**
 * The query-string names each list accepts in a saved view: its filters, and the sort keys of its
 * header links. `test/saved-views.test.ts` fails when a sort list drifts from the page's own.
 * Page numbers, notices and the remember flag are never part of a view.
 */
export const VIEW_WHITELISTS: Record<ViewList, Whitelist> = {
  deals: {
    filters: [
      'pipelineId',
      'stageId',
      'owner',
      'status',
      'q',
      'stageDays',
      'quietDays',
      'attention',
      'terms',
      'close',
      'kind',
    ],
    sorts: [
      'name',
      'company',
      'stage',
      'amount',
      'owner',
      'close',
      'weighted',
      'next',
      'status',
      'product',
      'pipeline',
      'referral',
    ],
  },
  companies: {
    filters: [...DIRECTORY_FILTERS, 'tier', 'due', 'team'],
    sorts: [
      'name',
      'lifecycle',
      'owner',
      'openDeals',
      'lastContact',
      'branch',
      'city',
      'tier',
      'industry',
      'state',
    ],
  },
  contacts: {
    filters: DIRECTORY_FILTERS,
    sorts: ['name', 'company', 'email', 'phone', 'owner', 'title'],
  },
  loans: {
    filters: ['status', 'product', 'officer', 'maturingWithin', 'borrower'],
    sorts: [
      'loan',
      'borrower',
      'product',
      'balance',
      'rate',
      'maturity',
      'officer',
      'status',
      'original',
      'balanceAsOf',
    ],
  },
  tasks: {
    filters: ['tab', 'type', 'priority', 'owner'],
    sorts: ['task', 'due', 'priority', 'owner', 'completed'],
  },
};

const MOST_VALUE = 100;
const SORT_DIRECTIONS = ['asc', 'desc'];

export function isViewList(name: string): name is ViewList {
  return (VIEW_LISTS as readonly string[]).includes(name);
}

/** Why a name and value are not allowed in this list's view, or null when they are. */
function refusal(list: ViewList, name: string, value: string): string | null {
  const allowed = VIEW_WHITELISTS[list];
  if (value.length > MOST_VALUE || [...value].some((char) => char.charCodeAt(0) < 32)) {
    return `The value of "${name}" is not allowed in a view.`;
  }
  if (name === 'sort') {
    return allowed.sorts.includes(value) ? null : 'That column is not one this list sorts by.';
  }
  if (name === 'dir') {
    return SORT_DIRECTIONS.includes(value) ? null : 'A sort goes up or down.';
  }
  const known = allowed.filters.includes(name) || name.startsWith(FILTER_PREFIX);
  return known ? null : `"${name}" is not a filter this list has.`;
}

/**
 * The chosen columns: every `cols` value joined, keys the list does not have left out, never an
 * error. A list without a column chooser drops them.
 */
function keepColumns(list: ViewList, all: URLSearchParams, kept: URLSearchParams): void {
  const text = isColumnList(list) ? columnsText(list, all.getAll(COLUMNS_PARAM)) : '';
  if (text) {
    kept.set(COLUMNS_PARAM, text);
  }
}

/**
 * The view's query in a fixed order, or a 400 naming the first thing the list does not accept.
 * Empty values are dropped; a leading "?" is ignored. Unknown column keys are left out silently.
 */
export function cleanViewQuery(list: ViewList, query: string): string {
  const all = new URLSearchParams(query.replace(/^\?/, ''));
  const kept = new URLSearchParams();
  for (const [name, value] of all) {
    const why = value === '' || name === COLUMNS_PARAM ? null : refusal(list, name, value);
    if (why) {
      throw new AppError(400, why);
    }
    if (value !== '' && name !== COLUMNS_PARAM && !kept.has(name)) {
      kept.set(name, value);
    }
  }
  keepColumns(list, all, kept);
  kept.sort();
  return kept.toString();
}

/**
 * The same check when a stored view is used: whatever the list would refuse is left out, so a
 * view saved before a filter was renamed still opens.
 */
export function usableViewQuery(list: ViewList, query: string): string {
  const all = new URLSearchParams(query);
  const kept = new URLSearchParams();
  for (const [name, value] of all) {
    const usable = name !== COLUMNS_PARAM && refusal(list, name, value) === null;
    if (value !== '' && usable && !kept.has(name)) {
      kept.set(name, value);
    }
  }
  keepColumns(list, all, kept);
  kept.sort();
  return kept.toString();
}

/** The query without its columns, and the columns on their own ('' for the usual ones). */
export function splitColumns(query: string): { filters: string; columns: string } {
  const params = new URLSearchParams(query);
  const columns = params.get(COLUMNS_PARAM) ?? '';
  params.delete(COLUMNS_PARAM);
  return { filters: params.toString(), columns };
}

/** A stored query and stored columns as one address query, in the fixed order. */
export function joinColumns(query: string, columns: string | null): string {
  const params = new URLSearchParams(query);
  if (columns) {
    params.set(COLUMNS_PARAM, columns);
  }
  params.sort();
  return params.toString();
}

/** One shipped view: a name and the query it opens. Defaults are code, not rows, so never edited. */
export type DefaultView = { name: string; query: string };

export const DEFAULT_VIEWS: Record<ViewList, DefaultView[]> = {
  deals: [
    { name: 'My open deals', query: 'owner=mine&status=open' },
    { name: 'Closing this quarter', query: 'close=quarter&owner=mine&status=open' },
    { name: 'Stuck', query: 'owner=mine&stageDays=30&status=open' },
  ],
  companies: [
    { name: 'My members', query: 'lifecycle=member&owner=mine' },
    { name: 'My prospects', query: 'lifecycle=prospect&owner=mine' },
    { name: 'Due for a touch', query: 'due=1&owner=mine' },
    { name: 'On my team', query: 'team=mine' },
  ],
  contacts: [],
  loans: [],
  tasks: [],
};

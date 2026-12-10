import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

export const PAGE_SIZE = 50;

export type PageSlice<Row> = {
  rows: Row[];
  page: number;
  pages: number;
  total: number;
  /** 1-based position of the first and last row shown; both 0 when there are no rows. */
  first: number;
  last: number;
};

/** One page of an already ordered list. A page past the end shows the last page. */
export function pageOf<Row>(all: Row[], params: URLSearchParams): PageSlice<Row> {
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const asked = Math.floor(Number(params.get('page')));
  const page = Number.isFinite(asked) ? Math.min(Math.max(asked, 1), pages) : 1;
  const start = (page - 1) * PAGE_SIZE;
  const rows = all.slice(start, start + PAGE_SIZE);
  const first = rows.length ? start + 1 : 0;
  return { rows, page, pages, total: all.length, first, last: first ? start + rows.length : 0 };
}

function pageLink(params: URLSearchParams, page: number, label: string, rel: string): SafeHtml {
  const query = new URLSearchParams(params);
  query.set('page', String(page));
  return html`<a class="button small" rel="${rel}" href="?${query.toString()}">${label}</a>`;
}

/** "Showing 51–100 of 340" with Previous and Next links that keep every filter in the query. */
export function pager(slice: PageSlice<unknown>, params: URLSearchParams): SafeHtml {
  if (slice.total === 0) {
    return html``;
  }
  const previous = slice.page > 1 ? pageLink(params, slice.page - 1, 'Previous', 'prev') : '';
  const next = slice.page < slice.pages ? pageLink(params, slice.page + 1, 'Next', 'next') : '';
  return html`<nav class="pager" aria-label="Pages">
    <p class="muted">
      Showing ${slice.first}–${slice.last} of ${slice.total}
      ${slice.pages > 1 ? `(page ${slice.page} of ${slice.pages})` : ''}
    </p>
    <div class="actions">${previous}${next}</div>
  </nav>`;
}

/** A CSV link's query: the filters as they are, without the page, since an export has every row. */
export function csvQuery(params: URLSearchParams): string {
  const query = new URLSearchParams(params);
  query.delete('page');
  return query.size ? `?${query.toString()}` : '';
}

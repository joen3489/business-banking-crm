import { csvLinksHidden } from '../export-policy.ts';
import { currentPagePath } from '../form-state.ts';
import { SafeHtml, html } from '../html.ts';
import { progressBar } from './goal-bar.ts';
import { NOTICE_PARAMS } from './sorting.ts';

export type Tone = 'neutral' | 'warn' | 'good' | 'bad' | 'info';
export type StatTile = {
  label: string;
  value: string | number;
  note?: string;
  /** One plain line under the figure, also its tooltip: what the figure means. */
  hint?: string;
  warn?: boolean;
  /** Percent of a target reached: draws a progress bar under the figure. */
  progress?: number;
  /** Shows the figure in the danger color while it is above zero, e.g. overdue tasks. */
  bad?: boolean;
  /** A tile that opens a report links to it; `current` marks the open one. */
  href?: string;
  current?: boolean;
};

/** The page title row: a heading with an optional badge, an optional subtitle and an optional group of buttons. */
export function pageHeader(
  title: string,
  subtitle?: string | SafeHtml,
  actions?: SafeHtml | SafeHtml[],
  badge?: SafeHtml,
  leading?: SafeHtml,
): SafeHtml {
  const sub = subtitle ? html`<p class="subtitle">${subtitle}</p>` : '';
  const buttons = actions ? html`<div class="actions">${actions}</div>` : '';
  return html`<div class="page-head">
    <div>
      <div class="title-row">
        ${leading ?? ''}
        <h1>${title}</h1>
        ${badge ?? ''}
      </div>
      ${sub}
    </div>
    ${buttons}
  </div>`;
}

/** A responsive row of summary figures. */
/** Whole dollars read faster in a tile: "$650,000.00" becomes "$650,000"; real cents stay. */
function tileValue(value: string | number): string | number {
  return typeof value === 'string' ? value.replace(/^(-?\$[\d,]+)\.00$/, '$1') : value;
}

export function isZero(value: string | number): boolean {
  return typeof value === 'number' ? value === 0 : /^\$?0(\.00)?$/.test(value);
}

function tileClass(tile: StatTile): string {
  if (isZero(tile.value)) {
    return 'tile zero';
  }
  return tile.bad ? 'tile bad' : 'tile';
}

export function statTiles(tiles: StatTile[]): SafeHtml {
  const items = tiles.map((tile) => {
    const noteClass = tile.warn ? 'note warn' : 'note';
    const note = tile.note ? html`<div class="${noteClass}">${tile.note}</div>` : '';
    const bar = tile.progress === undefined ? '' : progressBar(tile.progress);
    const hint = tile.hint ? html`<div class="hint">${tile.hint}</div>` : '';
    const body = html`<div class="label">${tile.label}</div>
      <div class="value">${tileValue(tile.value)}</div>
      ${note}${bar}${hint}`;
    const title = tile.hint ? html` title="${tile.hint}"` : '';
    const attributes = html`class="${tileClass(tile)}"${title}`;
    return tile.href
      ? html`<a ${attributes} href="${tile.href}" aria-current="${tile.current ? 'true' : 'false'}"
          >${body}</a
        >`
      : html`<div ${attributes}>${body}</div>`;
  });
  return html`<div class="tiles">${items}</div>`;
}

/** A white panel with a header row. */
export function card(title: string, body: SafeHtml): SafeHtml {
  return html`<section class="card">
    <h2>${title}</h2>
    <div class="card-body">${body}</div>
  </section>`;
}

/** A small rounded label. `warn` is for things that need attention. */
/** A stored value as words: "under_contract" becomes "Under contract". */
export function words(value: string): string {
  const text = value.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function pill(text: string, tone: Tone = 'neutral'): SafeHtml {
  return tone === 'neutral'
    ? html`<span class="pill">${text}</span>`
    : html`<span class="pill ${tone}">${text}</span>`;
}

/** The CSV export button: always a small secondary button in the page header's actions. */
export function csvButton(href: string): SafeHtml {
  if (csvLinksHidden()) {
    return html``;
  }
  return html`<a class="button small" href="${href}">Download CSV</a>`;
}

/** Query parameters that pick a view, not a filter: they survive Clear and do not count as set. */
const VIEW_PARAMS = ['tab', 'page', 'add', 'remember', 'sort', 'dir', ...NOTICE_PARAMS];

/** How many filters the current address sets. */
export function activeFilterCount(): number {
  const page = new URL(currentPagePath() ?? '/', 'http://local');
  return [...page.searchParams].filter(
    ([name, value]) => value !== '' && !VIEW_PARAMS.includes(name),
  ).length;
}

/**
 * A filter form behind a one-line "Filters · 2 on" control on every screen. On a wide screen it
 * stays open while no filter is set (the `idle` class) and folds away once one is, so the table
 * comes first on a filtered list; a phone keeps it folded.
 */
export function foldFilters(form: SafeHtml): SafeHtml {
  const count = activeFilterCount();
  const label = count > 0 ? `Filters · ${count} on` : 'Filters';
  return html`<details class="${count > 0 ? 'filter-fold' : 'filter-fold idle'}">
    <summary>${label}</summary>
    ${form}
  </details>`;
}

/** A list page's card: an optional filter row above the table, both inside one panel. */
export function listCard(table: SafeHtml, filters?: SafeHtml): SafeHtml {
  return html`<section class="card list-card">
    ${filters ? foldFilters(filters) : ''}${table}
  </section>`;
}

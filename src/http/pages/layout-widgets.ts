import { formatTileDollars, formatWholeDollars } from '../../money.ts';
import { COLUMNS_PARAM } from '../../domain/list-columns.ts';
import { csvLinksHidden } from '../export-policy.ts';
import { currentPagePath } from '../form-state.ts';
import { SafeHtml, html } from '../html.ts';
import { progressBar } from './goal-bar.ts';
import { tileDefinition } from './terms.ts';
import { tip } from './tip.ts';
import { NOTICE_PARAMS } from './sorting.ts';

export type Tone = 'neutral' | 'warn' | 'good' | 'bad' | 'info';
export type StatTile = {
  label: string;
  value: string | number;
  note?: string;
  /** What the figure means, shown in a tip on the label when the glossary has no line for it. */
  hint?: string;
  warn?: boolean;
  /** Percent of a target reached: draws a progress bar under the figure. */
  progress?: number;
  /** Shows the figure in the danger color while it is above zero, e.g. overdue tasks. */
  bad?: boolean;
  /** A tile that opens a report links to it; `current` marks the open one. */
  href?: string;
  current?: boolean;
  /** The exact figure behind a short one ("$17,632,600" behind "$17.6M"), shown in the label's tip. */
  exact?: string;
};

/** A money tile's figure: short on the tile, the exact whole dollars in its tip. */
export function tileMoney(cents: number): Pick<StatTile, 'value' | 'exact'> {
  const value = formatTileDollars(cents);
  const exact = formatWholeDollars(cents);
  return value === exact ? { value } : { value, exact };
}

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

/** What the tile's figure means: the glossary's line for its label, else the tile's own hint. */
function tileDefinitionOf(tile: StatTile): string | undefined {
  const meaning = tileDefinition(tile.label) ?? tile.hint;
  const exact = tile.exact ? `Exactly ${tile.exact}.` : undefined;
  return meaning && exact ? `${meaning} ${exact}` : (meaning ?? exact);
}

/**
 * A linked tile with a tip cannot be one big link (a button inside a link would follow the link),
 * so its label is the link and CSS stretches that link over the whole tile.
 */
function tipTile(tile: StatTile, definition: string, body: SafeHtml): SafeHtml {
  const label = tile.href
    ? html`<a
        class="tile-link"
        href="${tile.href}"
        aria-current="${tile.current ? 'true' : 'false'}"
        >${tile.label}</a
      >`
    : tile.label;
  const linked = tile.href ? ' linked' : '';
  return html`<div class="${tileClass(tile)}${linked}">
    <div class="label">${tip(label, definition, tile.label)}</div>
    ${body}
  </div>`;
}

function oneTile(tile: StatTile): SafeHtml {
  const noteClass = tile.warn ? 'note warn' : 'note';
  const note = tile.note ? html`<div class="${noteClass}">${tile.note}</div>` : '';
  const bar = tile.progress === undefined ? '' : progressBar(tile.progress);
  const figure = html`<div class="value">${tileValue(tile.value)}</div>
    ${note}${bar}`;
  const definition = tileDefinitionOf(tile);
  if (definition) {
    return tipTile(tile, definition, figure);
  }
  const body = html`<div class="label">${tile.label}</div>
    ${figure}`;
  return tile.href
    ? html`<a
        class="${tileClass(tile)}"
        href="${tile.href}"
        aria-current="${tile.current ? 'true' : 'false'}"
        >${body}</a
      >`
    : html`<div class="${tileClass(tile)}">${body}</div>`;
}

/** A responsive row of summary figures; a figure the glossary defines carries its tip on the label. */
export function statTiles(tiles: StatTile[]): SafeHtml {
  return html`<div class="tiles">${tiles.map(oneTile)}</div>`;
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

/**
 * Address parts that shape the page rather than filter it, such as the sort, columns and ticks.
 * They do not count as set filters, and nor does `view=standard` (the Standard tab).
 */
const VIEW_PARAMS = [
  'tab',
  'page',
  'add',
  'remember',
  'sort',
  'dir',
  COLUMNS_PARAM,
  'pick',
  'terms',
  ...NOTICE_PARAMS,
];

/** How many filters the current address sets. */
export function activeFilterCount(): number {
  const page = new URL(currentPagePath() ?? '/', 'http://local');
  return [...page.searchParams].filter(
    ([name, value]) =>
      value !== '' && !VIEW_PARAMS.includes(name) && `${name}=${value}` !== 'view=standard',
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

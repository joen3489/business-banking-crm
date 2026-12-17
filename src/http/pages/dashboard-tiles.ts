import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { Chart } from '../../charts/types.ts';
import type { Tile, TileDisplay } from '../../domain/dashboards.ts';
import { AppError } from '../../errors.ts';
import { formatWholeDollars } from '../../money.ts';
import { loadSavedReport } from '../../reports/builder-saved.ts';
import type { SavedReport } from '../../reports/builder-saved.ts';
import { runBuilder } from '../../reports/builder-sql.ts';
import type { Cell, Section } from '../../reports/table.ts';
import { chartFigure } from '../chart-svg.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { sectionTable } from './report-shell.ts';

/** Rows a tile reads at most; its report may ask for more on its own page. */
export const TILE_ROW_CAP = 1000;
const TABLE_ROWS = 10;
const BAR_LIMIT = 15;

export const GONE = 'This report is no longer available.';

export type RunTile =
  | { kind: 'gone' }
  | { kind: 'failed'; message: string }
  | { kind: 'ran'; report: SavedReport; section: Section };

/**
 * Runs a tile's saved report as the viewer: through the same 404 rule as `/reports/saved/:id` (an
 * archived report, or another person's private one, is a gap) and with the viewer's own sight, so
 * a walled team's figures never reach another team and `@me` is each viewer.
 */
export function runTile(db: DatabaseSync, actor: Actor, tile: Tile): RunTile {
  let report: SavedReport;
  try {
    report = loadSavedReport(db, actor, tile.saved_report_id);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) {
      return { kind: 'gone' };
    }
    throw error;
  }
  const definition = {
    ...report.definition,
    limit: Math.min(report.definition.limit, TILE_ROW_CAP),
  };
  try {
    return { kind: 'ran', report, section: runBuilder(db, definition, actor) };
  } catch (error) {
    if (error instanceof AppError && error.status < 500) {
      return { kind: 'failed', message: error.message };
    }
    throw error;
  }
}

/** A whole count with thousands separators: 1,000. */
const countText = (value: number): string => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const isMoney = (cell: Cell): cell is { cents: number } =>
  cell !== null && typeof cell === 'object' && 'cents' in cell;

/** The first column holding money, or -1. */
function moneyColumn(section: Section): number {
  return section.headers.findIndex((_header, index) =>
    section.rows.some((row) => isMoney(row[index] ?? null)),
  );
}

const countColumn = (section: Section) => section.headers.indexOf('Count');

function numberOf(cell: Cell | undefined): number {
  if (isMoney(cell ?? null)) {
    return (cell as { cents: number }).cents;
  }
  return typeof cell === 'number' ? cell : 0;
}

function sumOf(section: Section, column: number): number {
  return section.rows.reduce((sum, row) => sum + numberOf(row[column]), 0);
}

/** The grand count: the sum of a grouped report's Count column, or a list's rows. */
function grandCount(section: Section): number {
  const column = countColumn(section);
  return column < 0 ? section.rows.length : sumOf(section, column);
}

function capNote(section: Section): string {
  return section.rows.length >= TILE_ROW_CAP ? ` First ${countText(TILE_ROW_CAP)} rows.` : '';
}

/** `number`: the first money total, with the count under it; a report with no money shows the count. */
function numberBody(section: Section): SafeHtml {
  const money = moneyColumn(section);
  const count = grandCount(section);
  const rows = `${countText(count)} ${count === 1 ? 'row' : 'rows'}.${capNote(section)}`;
  if (money < 0) {
    return html`<p class="dash-figure">${countText(count)}</p>
      <p class="sub">${rows}</p>`;
  }
  return html`<p class="dash-figure">${formatWholeDollars(sumOf(section, money))}</p>
    <p class="sub">${section.headers[money]}, ${rows}</p>`;
}

const labelOfCell = (cell: Cell | undefined): string => {
  if (cell === null || cell === undefined) {
    return 'Not set';
  }
  return typeof cell === 'object' && 'text' in cell ? cell.text : String(numberOf(cell) || cell);
};

/** The first grouping's bars: each value of the first group, summed over a second group if any. */
function barChart(section: Section, title: string): Chart {
  const money = moneyColumn(section);
  const column = money < 0 ? countColumn(section) : money;
  const totals = new Map<string, number>();
  for (const row of section.rows) {
    const name = labelOfCell(row[0]);
    totals.set(name, (totals.get(name) ?? 0) + numberOf(row[column]));
  }
  const categories = [...totals.keys()].slice(0, BAR_LIMIT);
  const shown = section.headers[column] ?? 'Count';
  return {
    kind: 'bars',
    title,
    description: `${shown} by ${(section.headers[0] ?? '').toLowerCase()}.`,
    unit: money < 0 ? 'count' : 'dollars',
    categoryHeading: section.headers[0] ?? '',
    categories,
    series: [{ name: shown, values: categories.map((name) => totals.get(name) ?? 0) }],
    note:
      totals.size > BAR_LIMIT ? `The first ${BAR_LIMIT} of ${totals.size} are drawn.` : undefined,
  };
}

/** `table`: the first ten rows, as the report page draws them. */
function tableBody(section: Section, loans: boolean): SafeHtml {
  const shown = { ...section, rows: section.rows.slice(0, TABLE_ROWS) };
  const more =
    section.rows.length > TABLE_ROWS
      ? html`<p class="sub">First ${TABLE_ROWS} of ${section.rows.length} rows.</p>`
      : '';
  return html`<div class="scroll-x">${sectionTable(shown, !loans)}</div>
    ${more}`;
}

/** What a tile draws; bars need a grouping, so an ungrouped report draws as a table. */
export function tileBody(ran: { report: SavedReport; section: Section }, display: TileDisplay) {
  const { report, section } = ran;
  const loans = report.definition.object === 'loans';
  if (display === 'number') {
    return numberBody(section);
  }
  if (display === 'bars' && report.definition.groupBy) {
    return chartFigure(barChart(section, report.name));
  }
  const note =
    display === 'bars'
      ? html`<p class="sub">Bars need a grouping in the report, so it is shown as a table.</p>`
      : '';
  return html`${note}${tableBody(section, loans)}`;
}

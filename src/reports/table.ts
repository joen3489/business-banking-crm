import type { DatabaseSync } from 'node:sqlite';
import type { Chart } from '../charts/types.ts';
import type { Actor } from '../auth/actor.ts';
import type { ReportFilters } from './filters.ts';

/** One table cell: plain text or a number, money, a rate with a bar, or a link. */
export type Cell =
  string | number | null | { cents: number } | { bps: number } | { text: string; href: string };

export type Section = {
  slug: string;
  title: string;
  headers: string[];
  /** A second, smaller line under a heading (where the figure comes from), by column; '' for none. */
  headerNotes?: string[];
  /** One line shown under the table, such as a legend. */
  note?: string;
  /** A chart drawn above the table, from the same figures. */
  chart?: Chart;
  rows: Cell[][];
  /** 1-based columns to right-align. */
  numeric: number[];
  empty: string;
  /**
   * The phone's two-line row, by column: classes from `phone-rows.css` (`r-title`, `r-end`,
   * `r-sub`, `r-sub r-strong`, `r-act`), '' to hide the column on the phone. Without it the table
   * stacks into cards.
   */
  phone?: string[];
};

export type ReportContext = {
  db: DatabaseSync;
  actor: Actor;
  today: string;
  params: URLSearchParams;
  filters: ReportFilters;
};

export type Control =
  | 'range'
  | 'pipeline'
  | 'owner'
  | 'banker'
  | 'branch'
  | 'team'
  | 'product'
  | 'family'
  | 'close'
  | 'renewal'
  | 'period'
  | 'compare';

export type ReportDefinition = {
  slug: string;
  title: string;
  summary: string;
  controls: Control[];
  /** Months the date range covers when none is chosen; this quarter when absent. */
  defaultMonths?: number;
  /** A banker opening it with no owner chosen sees their own deals; a Team link widens it. */
  defaultMine?: boolean;
  /** Opened with no team and no owner chosen, it shows the viewer's own team, as Today does. */
  defaultTeam?: boolean;
  /** Who may open it: every signed-in role when absent. */
  access?: 'manager';
  /** A button in the page header for everyone who may open the report, such as Set limits. */
  action?: { href: string; label: string };
  build: (context: ReportContext) => Section[];
};

/** The cell as a CSV value: money in dollars, rates in percent. */
export function csvValue(cell: Cell): string | number | null {
  if (cell === null || typeof cell !== 'object') {
    return cell;
  }
  if ('cents' in cell) {
    return (cell.cents / 100).toFixed(2);
  }
  return 'bps' in cell ? (cell.bps / 100).toFixed(2) : cell.text;
}

/** The header row, then the rows, ready for `csvResult`. */
export function csvRows(section: Section): Array<Array<string | number | null>> {
  const notes = section.headerNotes ?? [];
  const headers = section.headers.map((header, index) =>
    notes[index] ? `${notes[index]}: ${header}` : header,
  );
  return [headers, ...section.rows.map((row) => row.map(csvValue))];
}

/** The rounded rate of `part` in `whole`, in basis points; zero when `whole` is zero. */
export function rateBps(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part * 10_000) / whole);
}

export function average(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

export function median(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const low = sorted[middle - 1] ?? 0;
  const high = sorted[middle] ?? 0;
  return sorted.length % 2 === 0 ? (low + high) / 2 : high;
}

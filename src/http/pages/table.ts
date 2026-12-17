import { SafeHtml, escapeHtml, html } from '../html.ts';
import { icon } from '../icons.ts';
import { ariaSortOf, sortHeader } from './sorting.ts';
import type { TableSort } from './sorting.ts';
import { headerDefinition } from './terms.ts';
import { tip } from './tip.ts';

/**
 * Gives each cell its column heading as `data-label`, so a phone can stack the row as a card. A row
 * with a spanning cell is left alone. Headings are escaped; the row itself is already safe markup.
 */
function labelCells(row: SafeHtml, headers: string[], notes: readonly string[]): SafeHtml {
  if (row.value.includes('colspan')) {
    return row;
  }
  let column = 0;
  const labelled = row.value.replace(/<td(?=[\s>])/g, () => {
    const note = notes[column];
    const heading = `${headers[column] ?? ''}${note ? ` (${note})` : ''}`;
    column += 1;
    return heading ? `<td data-label="${escapeHtml(heading)}"` : '<td';
  });
  return new SafeHtml(labelled);
}

export type TableOptions = {
  /** Header links that sort the list; see sorting.ts. */
  sort?: TableSort;
  /** An extra class on the table, for CSS that targets one list. */
  className?: string;
  /**
   * A tip per heading, keyed by the heading's text. Headings the glossary defines (Weighted, Days
   * in stage, Last touch and others) get theirs without being listed; an entry here wins.
   */
  hint?: Readonly<Record<string, string>>;
  /** Markup for the first heading in place of its text: the select-all control of a pick column. */
  firstHeading?: SafeHtml;
  /** Wraps the table in `.scroll-x`, so extra columns scroll inside the card instead of past it. */
  scroll?: boolean;
};

/** One `<th>`: the heading (a sort link when the list sorts), its tip and its small note. */
function headerCell(
  header: string,
  index: number,
  note: string | undefined,
  options: TableOptions,
) {
  if (index === 0 && options.firstHeading) {
    return html`<th scope="col" class="pick">${options.firstHeading}</th>`;
  }
  const text = options.sort ? sortHeader(header, options.sort, index) : header;
  const definition = options.hint?.[header] ?? headerDefinition(header);
  const label = definition ? tip(text, definition, header) : text;
  const sorted = ariaSortOf(options.sort, index);
  const small = note ? html`<small class="header-note">${note}</small>` : '';
  return sorted
    ? html`<th scope="col" aria-sort="${sorted}">${label}${small}</th>`
    : html`<th scope="col">${label}${small}</th>`;
}

/**
 * A table of ready-made `<tr>` rows, or the empty text when there are none. `numericColumns` are
 * 1-based column positions to right-align with tabular figures (up to column 8), header and cells alike.
 * `headerNotes` puts a small second line (a figure's source) under a heading; `options.hint` adds tips.
 */
export function table(
  headers: string[],
  rows: SafeHtml[],
  emptyText: string,
  numericColumns: readonly number[] = [],
  headerNotes: readonly string[] = [],
  options: TableOptions = {},
): SafeHtml {
  if (!rows.length) {
    return html`<div class="table-empty">
      <span class="empty-symbol">${icon('archive')}</span>
      <p>${emptyText}</p>
    </div>`;
  }
  const head = headers.map((header, index) =>
    headerCell(header, index, headerNotes[index], options),
  );
  const marks = [...numericColumns.map((column) => `num-${column}`), options.className ?? '']
    .filter(Boolean)
    .join(' ');
  const drawn = html`<table class="${marks}">
    <thead>
      <tr>
        ${head}
      </tr>
    </thead>
    <tbody>
      ${rows.map((row) => labelCells(row, headers, headerNotes))}
    </tbody>
  </table>`;
  return options.scroll ? html`<div class="scroll-x">${drawn}</div>` : drawn;
}

/** One column a list can draw: its key (see src/domain/list-columns.ts), heading, sort key and cell. */
export type ListColumn<Row> = {
  key: string;
  heading: string;
  /** The sort key of its header link; none for a column that does not sort. */
  sort?: string;
  /** Right-aligned with tabular figures. */
  numeric?: boolean;
  /** The whole `<td>` for a row. */
  cell: (row: Row) => SafeHtml;
  /** The row's value in a CSV download of the chosen columns. */
  csv: (row: Row) => string | number | null;
};

export type ColumnTableOptions<Row> = {
  emptyText: string;
  sort: { current: TableSort['current']; params: URLSearchParams };
  /** A leading checkbox cell per row, for the bulk actions; its heading is the select-all link. */
  pick?: { cell: (row: Row) => SafeHtml; heading: SafeHtml };
  /** The `<tr>` class of every row. */
  rowClass?: string;
  className?: string;
  /** Rows drawn after the others, such as a totals row. */
  after?: SafeHtml[];
};

/** The columns to draw, in the list's order: the chosen keys and the name column. */
export function pickColumns<Row>(
  columns: readonly ListColumn<Row>[],
  keys: readonly string[],
  always: string,
): ListColumn<Row>[] {
  return columns.filter((entry) => entry.key === always || keys.includes(entry.key));
}

/**
 * A list's table drawn from the columns chosen for it: headings, sort links, number alignment
 * and phone labels all follow the same list, so a column can come and go without breaking any.
 */
export function columnTable<Row>(
  columns: readonly ListColumn<Row>[],
  rows: readonly Row[],
  options: ColumnTableOptions<Row>,
): SafeHtml {
  const lead = options.pick ? 1 : 0;
  const headers = [...(options.pick ? [''] : []), ...columns.map((entry) => entry.heading)];
  const keys = [...(options.pick ? [undefined] : []), ...columns.map((entry) => entry.sort)];
  const numeric = columns.flatMap((entry, index) => (entry.numeric ? [index + 1 + lead] : []));
  const drawn = rows.map(
    (row) =>
      html`<tr class="${options.rowClass ?? ''}">
        ${options.pick ? options.pick.cell(row) : ''}${columns.map((entry) => entry.cell(row))}
      </tr>`,
  );
  const body = drawn.length ? [...drawn, ...(options.after ?? [])] : [];
  return table(headers, body, options.emptyText, numeric, [], {
    sort: { ...options.sort, keys },
    className: options.className,
    firstHeading: options.pick?.heading,
    scroll: true,
  });
}

/** A CSV of exactly the columns a list shows: their headings, then each row's values. */
export function chosenCsvRows<Row>(
  columns: readonly ListColumn<Row>[],
  rows: readonly Row[],
): Array<Array<string | number | null>> {
  return [
    columns.map((entry) => entry.heading),
    ...rows.map((row) => columns.map((entry) => entry.csv(row))),
  ];
}

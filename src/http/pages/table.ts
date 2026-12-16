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
};

/** One `<th>`: the heading (a sort link when the list sorts), its tip and its small note. */
function headerCell(
  header: string,
  index: number,
  note: string | undefined,
  options: TableOptions,
) {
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
  return html`<table class="${marks}">
    <thead>
      <tr>
        ${head}
      </tr>
    </thead>
    <tbody>
      ${rows.map((row) => labelCells(row, headers, headerNotes))}
    </tbody>
  </table>`;
}

import { SafeHtml, escapeHtml, html } from '../html.ts';
import { icon } from '../icons.ts';

/**
 * Gives each cell its column heading as `data-label`, so a phone can stack the row as a card. A row
 * with a spanning cell is left alone. Headings are escaped; the row itself is already safe markup.
 */
function labelCells(row: SafeHtml, headers: string[]): SafeHtml {
  if (row.value.includes('colspan')) {
    return row;
  }
  let column = 0;
  const labelled = row.value.replace(/<td(?=[\s>])/g, () => {
    const heading = headers[column] ?? '';
    column += 1;
    return heading ? `<td data-label="${escapeHtml(heading)}"` : '<td';
  });
  return new SafeHtml(labelled);
}

/**
 * A table of ready-made `<tr>` rows, or the empty text when there are none. `numericColumns` are
 * 1-based column positions to right-align with tabular figures (up to column 8), header and cells alike.
 */
export function table(
  headers: string[],
  rows: SafeHtml[],
  emptyText: string,
  numericColumns: readonly number[] = [],
): SafeHtml {
  if (!rows.length) {
    return html`<div class="table-empty">
      <span class="empty-symbol">${icon('archive')}</span>
      <p>${emptyText}</p>
    </div>`;
  }
  const head = headers.map((header) => html`<th scope="col">${header}</th>`);
  const marks = numericColumns.map((column) => `num-${column}`).join(' ');
  return html`<table class="${marks}">
    <thead>
      <tr>
        ${head}
      </tr>
    </thead>
    <tbody>
      ${rows.map((row) => labelCells(row, headers))}
    </tbody>
  </table>`;
}

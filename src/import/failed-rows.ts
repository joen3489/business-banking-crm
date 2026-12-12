import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sensitiveReason } from '../domain/sensitive.ts';
import { csvCell } from '../http/pages/widgets.ts';
import type { RowNote } from './summary.ts';

type ReadRow = { number: number; cells: Record<string, string> };

/** Where the failed rows of a batch go: beside its report. */
export function failedRowsPath(reportDir: string | undefined, batchId: string): string {
  return join(reportDir ?? 'data/imports', `${batchId}-failed-rows.csv`);
}

const WITHHELD = '[withheld: looks like an account, routing or Social Security number]';

/** A cell that looks like an account, routing or Social Security number is never written out again. */
function keepable(cell: string): string {
  return sensitiveReason(cell) ? WITHHELD : cell;
}

/**
 * A CSV of the rows that failed: the row number, every problem found, then the row's own cells under
 * the CRM's header names, so the file can be fixed and run again. Columns that are not read are not copied.
 */
export function writeFailedRows(
  path: string,
  headers: readonly string[],
  rows: readonly ReadRow[],
  errors: readonly RowNote[],
): void {
  const failed = rows.filter((row) => errors.some((error) => error.row === row.number));
  const lines = [['Row', 'Problems', ...headers].map(csvCell).join(',')];
  for (const row of failed) {
    const problems = errors.filter((error) => error.row === row.number).map((e) => e.message);
    const cells = headers.map((name) => keepable(row.cells[name] ?? ''));
    lines.push([row.number, problems.join(' | '), ...cells].map(csvCell).join(','));
  }
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${lines.join('\n')}\n`);
}

import { AppError } from '../errors.ts';
import { rowName } from './headers.ts';
import { CellError, MAPPINGS, RowIssues, mapRow } from './mappings.ts';
import type { Kind } from './mappings.ts';
import { resolveRow } from './resolve.ts';
import type { ResolveContext } from './resolve.ts';
import type { RowNote } from './summary.ts';

export type RowCells = { number: number; cells: Record<string, string> };

/** Problems the row's own cells did not show: names that resolve to nothing, found with what could be read. */
function resolveProblems(
  context: ResolveContext,
  kind: Kind,
  values: Record<string, unknown>,
): string[] {
  if (kind !== 'deals') {
    return [];
  }
  try {
    resolveRow(context, kind, '', values);
    return [];
  } catch (error) {
    if (error instanceof RowIssues) {
      return error.messages;
    }
    return error instanceof CellError || error instanceof AppError ? [error.message] : [];
  }
}

/** The mapped row, or every problem in it at once: cell errors together with unmapped names. */
export function mapOrExplain(context: ResolveContext, kind: Kind, cells: Record<string, string>) {
  try {
    return mapRow(MAPPINGS[kind], cells);
  } catch (error) {
    if (!(error instanceof RowIssues)) {
      throw error;
    }
    const found = resolveProblems(context, kind, error.values);
    const more = found.filter((text) => !error.messages.includes(text));
    throw new RowIssues([...error.messages, ...more], error.values);
  }
}

/** Every problem of a failed row, one note each, with the source key and the record's name. */
export function errorNotes(kind: Kind, row: RowCells, error: CellError | AppError): RowNote[] {
  const key = row.cells[MAPPINGS[kind].keyHeader] ?? '';
  const name = rowName(kind, row.cells);
  const messages = error instanceof RowIssues ? error.messages : [error.message];
  return messages.map((message) => ({ row: row.number, message, key, name }));
}

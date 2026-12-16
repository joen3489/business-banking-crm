import { basename } from 'node:path';
import { columnWarning } from './headers.ts';
import type { FieldChange } from './update-plan.ts';
import type { UnmappedNote } from './mapping-lookup.ts';

/** A problem in one row: the row number, the source's own key and the record's name, so it can be found. */
export type RowNote = { row: number; message: string; key?: string; name?: string };

export type DuplicateNote = {
  row: number;
  field: string;
  value: string;
  existingIds: string[];
  /** The existing records by name, so the batch page can link to them. */
  existing?: { id: string; name: string }[];
  earlierRows: number[];
};

export type ChangedNote = { row: number; key: string; fields: FieldChange[] };
export type ConflictNote = { row: number; key: string; fields: FieldChange[] };

export type ImportSummary = {
  system: string;
  kind: string;
  file: string;
  mode: 'dry_run' | 'commit';
  /** Present when columns are dropped or expected columns are absent; it leads every report of the run. */
  columnWarning?: string | null;
  columnCount?: number;
  /** Expected columns the file does not have. */
  missingColumns?: string[];
  rowsRead: number;
  /** Fully blank rows, skipped without an error. */
  blankRows?: number;
  /** Records created (or, in a dry run, that would be). */
  created: number;
  skippedAlreadyImported: number;
  /** Existing records changed from a changed source row (or, in a dry run, that would be). */
  updated?: number;
  /** Changed rows the CRM already matched; their new version is stored without a change. */
  matched?: number;
  /** Source rows whose content differs from the last import, with the field differences. */
  changed?: ChangedNote[];
  /** Changed rows held back because a person edited the same field in the CRM. */
  conflicts?: ConflictNote[];
  /** Lost reasons and products with no mapping; the run stops until they are mapped. */
  unmapped?: UnmappedNote[];
  duplicates: DuplicateNote[];
  errors: RowNote[];
  warnings: RowNote[];
  droppedColumns: string[];
  /** Refused rows an admin chose to leave out of a commit; the rest of the file was kept. */
  leftOutRows?: number[];
  /** A CSV of the rows that failed, next to the batch report. */
  failedRowsFile?: string;
};

export type Outcome = 'created' | 'updated' | 'skipped' | 'error';
export type Counters = {
  createdBy: Map<string, number>;
  /** The row and content of each source key's first appearance in this file. */
  keyRows: Map<string, { row: number; sha: string }>;
  rows: { row: number; outcome: Outcome }[];
};

export type ColumnFacts = { columnCount: number; dropped: string[]; missing: string[] };

export function newSummary(
  options: { system: string; kind: string; file: string; commit: boolean },
  rowsRead: number,
  columns: ColumnFacts,
): ImportSummary {
  const facts = {
    columnCount: columns.columnCount,
    droppedColumns: columns.dropped,
    missingColumns: columns.missing,
  };
  return {
    system: options.system,
    kind: options.kind,
    file: basename(options.file),
    mode: options.commit ? 'commit' : 'dry_run',
    columnWarning: columnWarning(facts),
    columnCount: columns.columnCount,
    missingColumns: columns.missing,
    rowsRead,
    blankRows: 0,
    created: 0,
    skippedAlreadyImported: 0,
    updated: 0,
    changed: [],
    conflicts: [],
    unmapped: [],
    duplicates: [],
    errors: [],
    warnings: [],
    droppedColumns: columns.dropped,
  };
}

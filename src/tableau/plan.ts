import { createHash } from 'node:crypto';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { fingerprintOf, maskedKey } from '../domain/fingerprint.ts';
import type { SensitiveKind } from '../domain/fingerprint.ts';
import { CellError } from '../import/mappings.ts';
import type { CsvRow } from '../import/csv.ts';
import { isSensitiveKind } from './feeds.ts';
import type { ColumnRow, FeedRow, KeyKind } from './feeds.ts';
import { resolveCompany, rmLookup } from './match.ts';
import { readFact } from './values.ts';

export type PlannedFact = { columnKey: string; text: string; sort: number | null };

/** One report row after sanitizing: nothing in it is a raw tax ID, account number or unkept column. */
export type PlannedRow = {
  keyText: string;
  keyDisplay: string;
  keyKind: KeyKind;
  last4: string;
  locator: string;
  companyId: string | null;
  learn: { kind: KeyKind; companyId: string } | null;
  rmValue: string | null;
  rmUserId: string | null;
  sha: string;
  payload: Record<string, unknown>;
  facts: PlannedFact[];
  status: 'new' | 'changed' | 'unchanged';
};

export type Plan = {
  rows: PlannedRow[];
  problems: string[];
  /** Rows refused or values dropped; counted, never quoted. */
  errors: number;
  matched: number;
  unmatched: number;
  rmUnknown: number;
};

type Key = { text: string; display: string; last4: string };

function readKey(feed: FeedRow, raw: string): Key | string {
  if (raw === '') {
    return 'the key is empty';
  }
  if (!isSensitiveKind(feed.key_kind)) {
    return { text: raw, display: raw, last4: '' };
  }
  const print = fingerprintOf(feed.key_kind as SensitiveKind, raw);
  return print
    ? { text: print.value, display: maskedKey(print.last4), last4: print.last4 }
    : 'the key is not a valid number for its kind';
}

function readFacts(
  columns: ColumnRow[],
  cells: Record<string, string>,
  problems: string[],
  at: number,
) {
  const facts: PlannedFact[] = [];
  for (const column of columns) {
    const cell = (cells[column.source_name] ?? '').trim();
    if (cell === '') {
      continue;
    }
    try {
      const fact = readFact(column.kind, cell);
      facts.push({ columnKey: column.column_key, text: fact.text, sort: fact.sort });
    } catch (error) {
      if (!(error instanceof CellError)) {
        throw error;
      }
      problems.push(`Row ${at}: ${column.label} ${error.message}; the value was not kept.`);
    }
  }
  return facts;
}

type Known = { row_sha: string; company_id: string | null; rm_user_id: string | null };

function statusOf(known: Known | undefined, row: Omit<PlannedRow, 'status'>): PlannedRow['status'] {
  if (!known) {
    return 'new';
  }
  const same =
    known.row_sha === row.sha &&
    known.company_id === row.companyId &&
    known.rm_user_id === row.rmUserId;
  return same ? 'unchanged' : 'changed';
}

type Context = {
  feed: FeedRow;
  columns: ColumnRow[];
  lookup: (value: string) => string | null;
  known: StatementSync;
  seen: Set<string>;
  db: DatabaseSync;
};

type Outcome = { row: PlannedRow; problems: string[] } | { refusal: string };

function buildRow(
  ctx: Context,
  csvRow: CsvRow,
  key: Key,
  found: { companyId: string | null; learn: PlannedRow['learn'] },
): Outcome {
  const { feed } = ctx;
  const rmValue = feed.rm_column ? (csvRow.cells[feed.rm_column] ?? '').trim() : '';
  const problems: string[] = [];
  const facts = readFacts(ctx.columns, csvRow.cells, problems, csvRow.number);
  const payload = {
    key: key.display,
    kind: feed.key_kind,
    rm: rmValue || null,
    columns: Object.fromEntries(facts.map((fact) => [fact.columnKey, fact.text])),
  };
  const base = {
    keyText: key.text,
    keyDisplay: key.display,
    keyKind: feed.key_kind,
    last4: key.last4,
    locator: `row ${csvRow.number}`,
    companyId: found.companyId,
    learn: found.learn,
    rmValue: rmValue || null,
    rmUserId: ctx.lookup(rmValue),
    sha: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
    payload,
    facts,
  };
  const known = ctx.known.get(feed.id, key.text) as Known | undefined;
  return { row: { ...base, status: statusOf(known, base) }, problems };
}

function planOne(ctx: Context, csvRow: CsvRow): Outcome {
  const { feed } = ctx;
  const raw = (csvRow.cells[feed.key_column] ?? '').trim();
  const key = csvRow.error ? csvRow.error : readKey(feed, raw);
  if (typeof key === 'string' || ctx.seen.has(key.text)) {
    return { refusal: typeof key === 'string' ? key : 'the key appears twice' };
  }
  ctx.seen.add(key.text);
  const found = resolveCompany(ctx.db, feed, { text: key.text, cells: csvRow.cells });
  return 'problem' in found ? { refusal: found.problem } : buildRow(ctx, csvRow, key, found);
}

/** Reads every report row into a decision, without writing anything. */
export function planRows(
  db: DatabaseSync,
  feed: FeedRow,
  columns: ColumnRow[],
  rows: CsvRow[],
): Plan {
  const known = db.prepare(
    'SELECT row_sha, company_id, rm_user_id FROM tableau_rows WHERE feed_id = ? AND key_text = ?',
  );
  const ctx: Context = { db, feed, columns, lookup: rmLookup(db), known, seen: new Set() };
  const plan: Plan = { rows: [], problems: [], errors: 0, matched: 0, unmatched: 0, rmUnknown: 0 };
  for (const csvRow of rows) {
    const outcome = planOne(ctx, csvRow);
    if ('refusal' in outcome) {
      plan.errors += 1;
      plan.problems.push(`Row ${csvRow.number}: ${outcome.refusal}; the row was not kept.`);
      continue;
    }
    const { row } = outcome;
    plan.rows.push(row);
    plan.errors += outcome.problems.length;
    plan.problems.push(...outcome.problems);
    plan.matched += row.companyId ? 1 : 0;
    plan.unmatched += row.companyId ? 0 : 1;
    plan.rmUnknown += row.rmValue !== null && row.rmUserId === null ? 1 : 0;
  }
  return plan;
}

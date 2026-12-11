import { sensitiveReason } from '../domain/sensitive.ts';
import { CellError, parseDateCell } from '../import/mappings.ts';
import { formatCents, formatRate, parseDollars, parsePercent } from '../money.ts';

export const FACT_KINDS = ['money', 'number', 'percent', 'text', 'date'] as const;
export type FactKind = (typeof FACT_KINDS)[number];

/** A kept value as shown (`text`) and as sorted and summed (`sort`: cents, basis points or the number). */
export type Fact = { text: string; sort: number | null };

/** A bare integer of 9 digits (a tax ID) or 12 to 17 digits (an account number) is never a figure. */
const ID_LIKE_NUMBER = /^(?:\d{9}|\d{12,17})$/;

function refuseIdLikeNumber(cell: string): void {
  if (ID_LIKE_NUMBER.test(cell.replace(/\s/g, ''))) {
    throw new CellError('looks like a tax ID or account number');
  }
}

function readNumber(text: string): number {
  refuseIdLikeNumber(text);
  const value = Number(text.replace(/,/g, ''));
  if (text.trim() === '' || Number.isNaN(value)) {
    throw new CellError('is not a number');
  }
  return value;
}

/** Reads one kept cell by its kind, or throws a CellError saying what was wrong (never the value). */
export function readFact(kind: FactKind, cell: string): Fact {
  if (kind === 'money') {
    refuseIdLikeNumber(cell);
    const cents = parseDollars(cell.replace(/\s/g, ''));
    if (Number.isNaN(cents)) {
      throw new CellError('is not a dollar amount');
    }
    return { text: formatCents(cents), sort: cents };
  }
  if (kind === 'percent') {
    const basisPoints = parsePercent(cell.replace(/[%\s]/g, ''));
    if (Number.isNaN(basisPoints)) {
      throw new CellError('is not a percent');
    }
    return { text: formatRate(basisPoints), sort: basisPoints };
  }
  if (kind === 'number') {
    const value = readNumber(cell);
    return { text: String(value), sort: value };
  }
  if (kind === 'date') {
    try {
      return { text: String(parseDateCell(cell)), sort: null };
    } catch {
      throw new CellError('is not a date');
    }
  }
  if (sensitiveReason(cell)) {
    throw new CellError('looks like an account, routing or Social Security number');
  }
  return { text: cell.slice(0, 500), sort: null };
}

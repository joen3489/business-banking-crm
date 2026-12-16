import { isEmail, normalizeEmail } from '../domain/normalize.ts';
import { localInputToUtc } from '../domain/time-zone.ts';
import { STATES } from '../enrichment/fields.ts';
import { parseDollars, parsePercent } from '../money.ts';

/** Raised for a cell that cannot be read; the row becomes an error row. */
export class CellError extends Error {}

/** Reads one cell. `warn` records something the reader fixed or left out, without failing the row. */
export type Parser = (text: string, warn: (message: string) => void) => unknown;

export const text: Parser = (value) => value;

export const email: Parser = (value) => {
  if (!isEmail(value)) {
    throw new CellError(`"${value}" is not an email address`);
  }
  return normalizeEmail(value);
};

/** Cells a spreadsheet uses for "nothing here". They are read as empty, with a warning. */
const EMPTY_MARKERS = new Set(['n/a', 'na', 'tbd', '-']);

export function isEmptyMarker(cell: string): boolean {
  return EMPTY_MARKERS.has(cell.trim().toLowerCase());
}

const MONEY = /^(-)?\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?([kKmM])?$/;
const MULTIPLIER: Record<string, number> = { k: 1000, m: 1000000 };

function centsOf(match: RegExpExecArray): number {
  const number = `${match[2] ?? ''}${match[3] ?? ''}`;
  const factor = MULTIPLIER[(match[4] ?? '').toLowerCase()];
  return factor
    ? Math.round(Number(number.replaceAll(',', '')) * factor * 100)
    : parseDollars(number);
}

/** Dollars written as `$1,200,000`, `1.2M`, `250k` or `(15000)`; a negative amount is refused. */
export const cents: Parser = (value) => {
  const compact = value.replace(/\s/g, '');
  const bracketed = /^\((.*)\)$/.exec(compact);
  const match = MONEY.exec(bracketed?.[1] ?? compact);
  const result = match ? centsOf(match) : Number.NaN;
  if (!match || Number.isNaN(result)) {
    throw new CellError(`"${value}" is not a dollar amount`);
  }
  if (bracketed || match[1]) {
    throw new CellError(`"${value}" is a negative amount; an amount cannot be negative`);
  }
  return result;
};

/** A whole number; a range such as `25-50` takes its lower bound, with a warning. */
export const count: Parser = (value, warn) => {
  const range = /^(\d[\d,]*)\s*-\s*(\d[\d,]*)$/.exec(value);
  if (range?.[1]) {
    warn(`"${value}" is a range; the lower bound ${range[1]} was used`);
  }
  const result = Number((range?.[1] ?? value).replace(/,/g, ''));
  if (!Number.isInteger(result) || result < 0) {
    throw new CellError(`"${value}" is not a whole number`);
  }
  return result;
};

export const basisPoints: Parser = (value) => {
  const result = parsePercent(value.replace(/[%\s]/g, ''));
  if (Number.isNaN(result)) {
    throw new CellError(`"${value}" is not a rate`);
  }
  return result;
};

/** `2026-12-31`, a timestamp that starts with one, or US month/day as `12/31/2026` or `12/31/26`. */
function isoDateOf(value: string): string {
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:\s.*)?$/.exec(value);
  if (iso?.[1]) {
    return iso[1];
  }
  if (!us) {
    return '';
  }
  const year = us[3] ?? '';
  const full = year.length === 2 ? `${Number(year) < 70 ? '20' : '19'}${year}` : year;
  return `${full}-${(us[1] ?? '').padStart(2, '0')}-${(us[2] ?? '').padStart(2, '0')}`;
}

export const date: Parser = (value) => {
  const result = isoDateOf(value);
  const real = result !== '' && !Number.isNaN(Date.parse(result));
  if (!real || new Date(result).toISOString().slice(0, 10) !== result) {
    throw new CellError(`"${value}" is not a date`);
  }
  return result;
};

const CLOCK = /^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})(?::\d{2})?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * When something happened in the source: an activity's date or a record's `Create Date`. A date alone
 * is noon UTC, so it stays on that calendar day in every US time zone; a time without a zone is the
 * credit union's clock (what the banker saw in HubSpot); a Z or an offset is kept.
 */
export const sourceMoment: Parser = (value, warn) => {
  const day = date(value, warn) as string;
  const clock = CLOCK.exec(value.trim());
  if (!clock) {
    return `${day}T12:00:00.000Z`;
  }
  if (!clock[2]) {
    return localInputToUtc(`${day}T${clock[1]}`);
  }
  const instant = new Date(value.trim().replace(' ', 'T'));
  if (Number.isNaN(instant.getTime())) {
    throw new CellError(`"${value}" is not a date and time`);
  }
  return instant.toISOString();
};

/** A source `Create Date`, read like an activity date. */
export const createdAt: Parser = sourceMoment;

/** "Ohio" becomes "OH"; text that is no US state stays as typed. */
export const state: Parser = (value) => {
  const wanted = value.trim().toLowerCase();
  const found = STATES.find(
    ([code, name]) => code.toLowerCase() === wanted || name.toLowerCase() === wanted,
  );
  return found ? found[0] : value;
};

/** Several values in one cell, separated by `;` or `,`. */
export const list: Parser = (value) =>
  value
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean);

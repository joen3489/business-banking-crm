import { addMonths } from '../dates.ts';
import { addDays } from '../domain/key-dates.ts';

/** The relative date choices a report filter offers, in the order they are listed. */
export const RELATIVE_RANGES = [
  ['today', 'Today'],
  ['this_week', 'This week'],
  ['this_month', 'This month'],
  ['this_quarter', 'This quarter'],
  ['this_year', 'This year'],
  ['last_month', 'Last month'],
  ['last_quarter', 'Last quarter'],
  ['next_30', 'Next 30 days'],
  ['next_60', 'Next 60 days'],
  ['next_90', 'Next 90 days'],
] as const;

const KEYS: readonly string[] = RELATIVE_RANGES.map(([key]) => key);

export function isRelativeKey(key: string): boolean {
  return KEYS.includes(key);
}

function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function quarterStart(date: string): string {
  const month = Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1;
  return `${date.slice(0, 4)}-${String(month).padStart(2, '0')}-01`;
}

/** Monday of the week holding `date`. */
export function weekStart(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

function span(start: string, months: number): [string, string] {
  return [start, addDays(addMonths(start, months), -1)];
}

/** First and last day (inclusive) of a relative range as of `today`; undefined for an unknown key. */
export function relativeRange(key: string, today: string): [string, string] | undefined {
  const ranges: Record<string, () => [string, string]> = {
    today: () => [today, today],
    this_week: () => [weekStart(today), addDays(weekStart(today), 6)],
    this_month: () => span(monthStart(today), 1),
    this_quarter: () => span(quarterStart(today), 3),
    this_year: () => [`${today.slice(0, 4)}-01-01`, `${today.slice(0, 4)}-12-31`],
    last_month: () => span(addMonths(monthStart(today), -1), 1),
    last_quarter: () => span(addMonths(quarterStart(today), -3), 3),
    next_30: () => [today, addDays(today, 30)],
    next_60: () => [today, addDays(today, 60)],
    next_90: () => [today, addDays(today, 90)],
  };
  return ranges[key]?.();
}

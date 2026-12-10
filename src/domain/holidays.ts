import { addDays } from './key-dates.ts';

export type Holiday = { date: string; name: string };

const pad = (value: number): string => String(value).padStart(2, '0');

function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/** The nth (1-based) given weekday (0 = Sunday) of a month. */
function nthWeekday(year: number, month: number, day: number, nth: number): string {
  const first = `${year}-${pad(month)}-01`;
  const offset = (day - weekday(first) + 7) % 7;
  return addDays(first, offset + (nth - 1) * 7);
}

/** The last given weekday of a month. */
function lastWeekday(year: number, month: number, day: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = `${year}-${pad(month)}-${pad(lastDay)}`;
  return addDays(last, -((weekday(last) - day + 7) % 7));
}

/** A fixed-date holiday as the Federal Reserve observes it: Sunday moves to Monday, Saturday stays. */
function fixedDate(year: number, month: number, day: number, name: string): Holiday {
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return weekday(date) === 0
    ? { date: addDays(date, 1), name: `${name} (observed)` }
    : { date, name };
}

const MONDAY = 1;
const THURSDAY = 4;

/** The eleven Federal Reserve holidays of a year, by date. Computed, never looked up. */
export function federalReserveHolidays(year: number): Holiday[] {
  const holidays: Holiday[] = [
    fixedDate(year, 1, 1, "New Year's Day"),
    { date: nthWeekday(year, 1, MONDAY, 3), name: 'Martin Luther King Jr. Day' },
    { date: nthWeekday(year, 2, MONDAY, 3), name: "Washington's Birthday" },
    { date: lastWeekday(year, 5, MONDAY), name: 'Memorial Day' },
    fixedDate(year, 6, 19, 'Juneteenth National Independence Day'),
    fixedDate(year, 7, 4, 'Independence Day'),
    { date: nthWeekday(year, 9, MONDAY, 1), name: 'Labor Day' },
    { date: nthWeekday(year, 10, MONDAY, 2), name: 'Columbus Day' },
    fixedDate(year, 11, 11, 'Veterans Day'),
    { date: nthWeekday(year, 11, THURSDAY, 4), name: 'Thanksgiving Day' },
    fixedDate(year, 12, 25, 'Christmas Day'),
  ];
  return holidays.sort((left, right) => left.date.localeCompare(right.date));
}

import type { DatabaseSync } from 'node:sqlite';
import { todayIn } from '../dates.ts';
import { addDays } from '../domain/key-dates.ts';
import { configuredTimeZone, localInputToUtc, utcToLocalInput } from '../domain/time-zone.ts';

/** When a sequence may send: a local time window, optionally on business days only. */
export type SendRule = {
  start: string;
  end: string;
  businessDaysOnly: boolean;
  /** Dates (ISO) that are not business days, besides weekends. */
  holidays?: ReadonlySet<string>;
};

const NO_HOLIDAYS: ReadonlySet<string> = new Set();

function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

export function isBusinessDay(date: string, holidays: ReadonlySet<string> = NO_HOLIDAYS): boolean {
  const day = weekday(date);
  return day !== 0 && day !== 6 && !holidays.has(date);
}

/** The date `count` business days after `date` (weekends and the given holidays skipped). */
export function addBusinessDays(
  date: string,
  count: number,
  holidays: ReadonlySet<string> = NO_HOLIDAYS,
): string {
  let current = date;
  let left = count;
  while (left > 0) {
    current = addDays(current, 1);
    if (isBusinessDay(current, holidays)) {
      left -= 1;
    }
  }
  return current;
}

/** True when `at` falls inside the rule's window, in the working time zone. */
export function inSendWindow(at: Date, rule: SendRule, timeZone = configuredTimeZone()): boolean {
  const local = utcToLocalInput(at.toISOString(), timeZone);
  const date = local.slice(0, 10);
  const time = local.slice(11, 16);
  if (rule.businessDaysOnly && !isBusinessDay(date, rule.holidays)) {
    return false;
  }
  return time >= rule.start && time < rule.end;
}

/** The moment the step `delay` business days after `from` becomes due: the window's start that day. */
export function nextSendAt(
  from: Date,
  delay: number,
  rule: SendRule,
  timeZone = configuredTimeZone(),
): string {
  const date = todayIn(timeZone, from);
  const target = rule.businessDaysOnly
    ? addBusinessDays(date, delay, rule.holidays)
    : addDays(date, delay);
  return localInputToUtc(`${target}T${rule.start}`, timeZone);
}

/** The local calendar date of an instant. */
export function localDay(at: Date | string, timeZone = configuredTimeZone()): string {
  return todayIn(timeZone, typeof at === 'string' ? new Date(at) : at);
}

/** Every holiday date in the calendar. */
export function loadHolidays(db: DatabaseSync): ReadonlySet<string> {
  const rows = db.prepare('SELECT on_date FROM holidays').all() as { on_date: string }[];
  return new Set(rows.map((row) => row.on_date));
}

type RuleSource = {
  send_window_start: string;
  send_window_end: string;
  business_days_only: number;
};

/** A sequence's send rule, with the holiday calendar. */
export function sendRuleOf(db: DatabaseSync, sequence: RuleSource): SendRule {
  return {
    start: sequence.send_window_start,
    end: sequence.send_window_end,
    businessDaysOnly: sequence.business_days_only === 1,
    holidays: loadHolidays(db),
  };
}

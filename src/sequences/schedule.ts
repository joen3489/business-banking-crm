import { todayIn } from '../dates.ts';
import { addDays } from '../domain/key-dates.ts';
import { configuredTimeZone, localInputToUtc, utcToLocalInput } from '../domain/time-zone.ts';

/** When a sequence may send: a local time window, optionally Monday to Friday only. */
export type SendRule = { start: string; end: string; businessDaysOnly: boolean };

function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

export function isBusinessDay(date: string): boolean {
  const day = weekday(date);
  return day !== 0 && day !== 6;
}

/** The date `count` business days after `date` (weekends skipped; no holiday calendar). */
export function addBusinessDays(date: string, count: number): string {
  let current = date;
  let left = count;
  while (left > 0) {
    current = addDays(current, 1);
    if (isBusinessDay(current)) {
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
  if (rule.businessDaysOnly && !isBusinessDay(date)) {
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
  const target = rule.businessDaysOnly ? addBusinessDays(date, delay) : addDays(date, delay);
  return localInputToUtc(`${target}T${rule.start}`, timeZone);
}

/** The local calendar date of an instant. */
export function localDay(at: Date | string, timeZone = configuredTimeZone()): string {
  return todayIn(timeZone, typeof at === 'string' ? new Date(at) : at);
}

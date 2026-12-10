import { DEFAULT_TIME_ZONE, configuredTimeZone } from './domain/time-zone.ts';

export const DEFAULT_TIMEZONE = DEFAULT_TIME_ZONE;

/** The calendar date (YYYY-MM-DD) at `instant` in the given IANA time zone. */
export function todayIn(timeZone: string, instant: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Today in the zone named by CRM_TIME_ZONE, defaulting to America/New_York. */
export function configuredToday(): string {
  return todayIn(configuredTimeZone());
}

/** A date some months later, on the same day or the month's last day when it is shorter. */
export function addMonths(iso: string, months: number): string {
  const [year = 0, month = 1, day = 1] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

/** The local calendar date of a stored timestamp; a plain date is returned as it is. */
export function configuredDateOf(stamp: string): string {
  return stamp.length === 10 ? stamp : todayIn(configuredTimeZone(), new Date(stamp));
}

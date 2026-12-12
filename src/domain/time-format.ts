import { configuredTimeZone } from './time-zone.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RECENT_DAYS = 7;
const DAY_MS = 86_400_000;
const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

type Clock = {
  year: string;
  month: number;
  day: number;
  hour: string;
  minute: string;
  mark: string;
};

const CLOCK_FORMATS = new Map<string, Intl.DateTimeFormat>();

function clockFormat(timeZone: string): Intl.DateTimeFormat {
  let format = CLOCK_FORMATS.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: true,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    CLOCK_FORMATS.set(timeZone, format);
  }
  return format;
}

function clockIn(instant: Date, timeZone: string): Clock {
  const parts = clockFormat(timeZone).formatToParts(instant);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return {
    year: part('year'),
    month: Number(part('month')),
    day: Number(part('day')),
    hour: part('hour'),
    minute: part('minute'),
    mark: part('dayPeriod').toUpperCase(),
  };
}

/** "Dec 13, 2026" from an ISO date; anything else is returned as given. */
export function dateText(iso: string | null): string {
  const match = PLAIN_DATE.exec(iso ?? '');
  if (!match) {
    return iso ?? '';
  }
  return `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Tue Dec 15" from an ISO date; anything else is returned as given. */
export function weekdayDateText(iso: string | null): string {
  const match = PLAIN_DATE.exec(iso ?? '');
  if (!match) {
    return iso ?? '';
  }
  const weekday = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return `${WEEKDAYS[weekday]} ${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}`;
}

/** The instant a stored timestamp names, or null when it is not one. */
function instantOf(stamp: string): Date | null {
  const instant = new Date(stamp);
  return PLAIN_DATE.test(stamp) || Number.isNaN(instant.getTime()) ? null : instant;
}

/**
 * "Dec 12, 10:40 AM" for a stored UTC timestamp, on the clock of `timeZone`. The year is added when
 * it is not the year of `now` ("Dec 12, 2025, 10:40 AM"). A plain date is shown as a date.
 */
export function stampText(
  stamp: string,
  now: Date = new Date(),
  timeZone: string = configuredTimeZone(),
): string {
  const instant = instantOf(stamp);
  if (!instant) {
    return dateText(stamp);
  }
  const at = clockIn(instant, timeZone);
  const day = `${MONTHS[at.month - 1]} ${at.day}`;
  const year = at.year === clockIn(now, timeZone).year ? '' : `, ${at.year}`;
  return `${day}${year}, ${at.hour}:${at.minute} ${at.mark}`;
}

/** The local calendar day number (days since the epoch) of an instant in `timeZone`. */
function dayNumber(instant: Date, timeZone: string): number {
  const at = clockIn(instant, timeZone);
  return Date.UTC(Number(at.year), at.month - 1, at.day) / DAY_MS;
}

/**
 * "Today", "Yesterday" or "3 days ago" for a timestamp in the last week, counted in local calendar
 * days. Older, future and unreadable values give null so the caller shows the full date.
 */
export function recencyText(
  stamp: string,
  now: Date = new Date(),
  timeZone: string = configuredTimeZone(),
): string | null {
  const instant = instantOf(stamp);
  if (!instant) {
    return null;
  }
  const days = dayNumber(now, timeZone) - dayNumber(instant, timeZone);
  if (days < 0 || days > RECENT_DAYS) {
    return null;
  }
  if (days === 0) {
    return 'Today';
  }
  return days === 1 ? 'Yesterday' : `${days} days ago`;
}

/** "Eastern" for America/New_York: the zone's name without "Standard", "Daylight" or "Time". */
export function zoneName(timeZone: string = configuredTimeZone(), at: Date = new Date()): string {
  const long = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'long' })
    .formatToParts(at)
    .find((item) => item.type === 'timeZoneName')?.value;
  return (long ?? timeZone).replace(/ (Standard |Daylight |Summer )?Time$/, '');
}

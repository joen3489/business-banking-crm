export const DEFAULT_TIME_ZONE = 'America/New_York';

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Throws when `name` is not an IANA time zone this runtime knows. */
export function assertTimeZone(name: string): string {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: name });
  } catch {
    throw new Error(`CRM_TIME_ZONE "${name}" is not a valid IANA time zone name`);
  }
  return name;
}

/** The zone the staff work in: CRM_TIME_ZONE (or the older CRM_TIMEZONE), else America/New_York. */
export function configuredTimeZone(env: Record<string, string | undefined> = process.env): string {
  return env.CRM_TIME_ZONE || env.CRM_TIMEZONE || DEFAULT_TIME_ZONE;
}

type ZonedParts = { date: string; hour: string; minute: string; second: string };

function partsIn(timeZone: string, instantMs: number): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instantMs));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '00';
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    hour: part('hour'),
    minute: part('minute'),
    second: part('second'),
  };
}

/** The zone's offset from UTC, in milliseconds, at an instant. */
function offsetAt(timeZone: string, instantMs: number): number {
  const local = partsIn(timeZone, instantMs);
  const asUtc = Date.parse(`${local.date}T${local.hour}:${local.minute}:${local.second}Z`);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/**
 * A `datetime-local` value ("2026-03-08T09:30") read as wall-clock time in `timeZone`, as a UTC ISO
 * timestamp. Text in any other shape (a date, or a time that already ends in Z) is returned as it is,
 * so the command reports the problem. A time skipped by a clock change moves forward by the gap.
 */
export function localInputToUtc(text: string, timeZone = configuredTimeZone()): string {
  const wallAsUtc = LOCAL_INPUT.test(text) ? Date.parse(`${text}:00Z`) : Number.NaN;
  if (Number.isNaN(wallAsUtc)) {
    return text;
  }
  const day = 86_400_000;
  const candidates = [
    wallAsUtc - offsetAt(timeZone, wallAsUtc - day),
    wallAsUtc - offsetAt(timeZone, wallAsUtc + day),
  ].sort((left, right) => left - right);
  const matching = candidates.find(
    (ms) => utcToLocalInput(new Date(ms).toISOString(), timeZone) === text,
  );
  return new Date(matching ?? candidates[1] ?? wallAsUtc).toISOString();
}

/** A stored UTC timestamp as a `datetime-local` value in `timeZone`; a plain date is returned as it is. */
export function utcToLocalInput(stamp: string, timeZone = configuredTimeZone()): string {
  const instant = Date.parse(stamp);
  if (stamp.length === 10 || Number.isNaN(instant)) {
    return stamp.slice(0, 16);
  }
  const local = partsIn(timeZone, instant);
  return `${local.date}T${local.hour}:${local.minute}`;
}

/** "2026-12-09 14:30" for a stored UTC timestamp, in `timeZone`. */
export function localTimeText(stamp: string, timeZone = configuredTimeZone()): string {
  return utcToLocalInput(stamp, timeZone).replace('T', ' ');
}

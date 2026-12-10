import { createHash } from 'node:crypto';
import { GRAPH_ROOT, getJson } from '../mail/graph.ts';
import type { GraphAuth } from '../mail/graph.ts';

export const WINDOW_DAYS_BACK = 30;
export const WINDOW_DAYS_AHEAD = 60;
const DAY_MS = 86_400_000;
const MAX_EVENTS = 2000;
const MAX_SUBJECT_CHARS = 500;
const MAX_LOCATION_CHARS = 200;
const PREFER = 'outlook.timezone="UTC", IdType="ImmutableId", odata.maxpagesize=100';
/** Never selects `body`, `bodyPreview` or `onlineMeeting`: join links and notes are not read. */
const SELECT =
  'id,iCalUId,subject,start,end,originalStart,location,organizer,attendees,isCancelled,sensitivity,categories,lastModifiedDateTime,type';

export type CalendarPerson = { address: string; name: string | null };

/** One event as the sync keeps it in memory; the command re-validates it. */
export type CalendarEvent = {
  /** Stable per event; one occurrence of a series is `<iCalUId>#<original start>`. */
  uid: string;
  graphIdHash: string;
  subject: string;
  location: string | null;
  start: string;
  end: string;
  lastModified: string;
  organizer: CalendarPerson | null;
  attendees: CalendarPerson[];
  sensitivity: string;
  categories: string[];
  cancelled: boolean;
};

export type Window = { start: string; end: string };

export function windowAround(now: Date): Window {
  const iso = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    start: iso(now.getTime() - WINDOW_DAYS_BACK * DAY_MS),
    end: iso(now.getTime() + WINDOW_DAYS_AHEAD * DAY_MS),
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function utcStamp(value: unknown): string {
  const raw = text((value as { dateTime?: unknown } | null)?.dateTime);
  const parsed = Date.parse(raw.endsWith('Z') ? raw : `${raw}Z`);
  return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function personOf(value: unknown): CalendarPerson | null {
  const entry = (value as { emailAddress?: { address?: unknown; name?: unknown } } | null)
    ?.emailAddress;
  const address = text(entry?.address).trim().toLowerCase();
  return address.includes('@') ? { address, name: text(entry?.name).trim() || null } : null;
}

/** A place, never a link: a location that holds a web address (a meeting join link) is dropped. */
function locationOf(value: unknown): string | null {
  const name = text((value as { displayName?: unknown } | null)?.displayName).trim();
  return name && !/https?:\/\//i.test(name) ? name.slice(0, MAX_LOCATION_CHARS) : null;
}

/** A single event is its iCalUId; one occurrence of a series adds its original start. */
function uidOf(item: Record<string, unknown>, iCalUid: string, start: string): string {
  return text(item.type) === 'singleInstance'
    ? iCalUid
    : `${iCalUid}#${utcStamp(item.originalStart) || start}`;
}

function parseEvent(item: Record<string, unknown>): CalendarEvent | null {
  const start = utcStamp(item.start);
  const end = utcStamp(item.end);
  const id = text(item.id);
  const iCalUid = text(item.iCalUId);
  if (!start || !end || !id || !iCalUid) {
    return null;
  }
  const attendees = Array.isArray(item.attendees) ? item.attendees : [];
  return {
    uid: uidOf(item, iCalUid, start),
    graphIdHash: createHash('sha256').update(id).digest('hex'),
    subject: text(item.subject).slice(0, MAX_SUBJECT_CHARS),
    location: locationOf(item.location),
    start,
    end,
    lastModified: text(item.lastModifiedDateTime) || start,
    organizer: personOf(item.organizer),
    attendees: attendees.flatMap((entry) => personOf(entry) ?? []),
    sensitivity: text(item.sensitivity) || 'normal',
    categories: Array.isArray(item.categories) ? item.categories.map(text) : [],
    cancelled: item.isCancelled === true,
  };
}

/** Reads the whole window, page by page. Any failure throws, so a partial read is never stored. */
export async function readCalendarWindow(
  auth: GraphAuth,
  window: Window,
): Promise<CalendarEvent[]> {
  const query = `startDateTime=${encodeURIComponent(window.start)}&endDateTime=${encodeURIComponent(window.end)}`;
  let url: string | null = `${GRAPH_ROOT}/me/calendarView?${query}&$select=${SELECT}&$top=100`;
  const events: CalendarEvent[] = [];
  while (url) {
    const body = await getJson(auth, url, PREFER);
    const items = Array.isArray(body.value) ? (body.value as Record<string, unknown>[]) : [];
    events.push(...items.flatMap((item) => parseEvent(item) ?? []));
    if (events.length > MAX_EVENTS) {
      throw new Error('The calendar window holds too many events');
    }
    const next = body['@odata.nextLink'];
    url = typeof next === 'string' ? next : null;
  }
  return events;
}

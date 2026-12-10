/**
 * The demo's calendar: fictional events for each demo banker, dated from the clock given, answered
 * through the same Graph calendarView URL the real client reads. Per banker: two upcoming meetings
 * with known contacts, one past meeting, one private event (skipped), one internal-only meeting
 * (skipped), and one meeting with a known contact that the second read reports as cancelled.
 */
import { GRAPH_ROOT } from '../mail/graph.ts';
import { ACCESS_PREFIX } from './graph.ts';
import { DEMO_STAFF_DOMAIN, DEMO_USERS, demoContactEmail } from './seed-data.ts';

const DAY_MS = 86_400_000;
const CALENDAR_VIEW = `${GRAPH_ROOT}/me/calendarView`;

type DemoEvent = {
  key: string;
  daysFromNow: number;
  hour: number;
  minutes: number;
  subject: string;
  location: string;
  /** A seeded contact (company index, contact index), or the credit union's own colleague. */
  with: readonly [number, 0 | 1] | 'colleague';
  sensitivity?: 'private';
  /** Reported as cancelled from the second read on. */
  cancelledLater?: true;
};

const PRIYA: readonly DemoEvent[] = [
  {
    key: 'a',
    daysFromNow: 1,
    hour: 15,
    minutes: 45,
    subject: 'Equipment financing review',
    location: 'Cobalt Ridge Machining, Toledo',
    with: [1, 0],
  },
  {
    key: 'b',
    daysFromNow: 3,
    hour: 19,
    minutes: 60,
    subject: 'Fleet financing term sheet',
    location: 'Microsoft Teams Meeting',
    with: [4, 0],
  },
  {
    key: 'c',
    daysFromNow: -4,
    hour: 14,
    minutes: 30,
    subject: 'Annual relationship review',
    location: 'Branch conference room',
    with: [6, 0],
  },
  {
    key: 'd',
    daysFromNow: 2,
    hour: 13,
    minutes: 60,
    subject: 'Appointment',
    location: '',
    with: [1, 0],
    sensitivity: 'private',
  },
  {
    key: 'e',
    daysFromNow: 1,
    hour: 14,
    minutes: 30,
    subject: 'Pipeline huddle',
    location: 'Room 2',
    with: 'colleague',
  },
  {
    key: 'f',
    daysFromNow: 5,
    hour: 16,
    minutes: 60,
    subject: 'Site visit',
    location: 'Cobalt Ridge Machining, Toledo',
    with: [1, 0],
    cancelledLater: true,
  },
];

const TOM: readonly DemoEvent[] = [
  {
    key: 'a',
    daysFromNow: 1,
    hour: 16,
    minutes: 60,
    subject: 'Board packet walkthrough',
    location: 'Microsoft Teams Meeting',
    with: [13, 1],
  },
  {
    key: 'b',
    daysFromNow: 4,
    hour: 14,
    minutes: 45,
    subject: 'Revised proposal discussion',
    location: 'Our office',
    with: [24, 0],
  },
  {
    key: 'c',
    daysFromNow: -3,
    hour: 15,
    minutes: 30,
    subject: 'Line renewal check-in',
    location: 'Phone',
    with: [21, 1],
  },
  {
    key: 'd',
    daysFromNow: 2,
    hour: 17,
    minutes: 60,
    subject: 'Personal',
    location: '',
    with: [13, 1],
    sensitivity: 'private',
  },
  {
    key: 'e',
    daysFromNow: 2,
    hour: 15,
    minutes: 30,
    subject: 'Credit committee prep',
    location: 'Room 4',
    with: 'colleague',
  },
  {
    key: 'f',
    daysFromNow: 6,
    hour: 15,
    minutes: 60,
    subject: 'Facility tour',
    location: 'Marine yard',
    with: [13, 1],
    cancelledLater: true,
  },
];

const EVENTS_BY_USER: Record<string, readonly DemoEvent[]> = { priya: PRIYA, tom: TOM };

function mailboxOf(headers: Headers): string | null {
  const bearer = headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  return bearer.startsWith(ACCESS_PREFIX) ? bearer.slice(ACCESS_PREFIX.length) : null;
}

function person(address: string) {
  return { emailAddress: { address, name: address.split('@')[0] ?? address } };
}

function utc(time: number) {
  return { dateTime: new Date(time).toISOString().replace('Z', '0000'), timeZone: 'UTC' };
}

function toGraphEvent(mailbox: string, event: DemoEvent, now: Date, read: number) {
  const day = new Date(now.getTime() + event.daysFromNow * DAY_MS);
  day.setUTCHours(event.hour, 0, 0, 0);
  const start = day.getTime();
  const guest =
    event.with === 'colleague' ? `colleague@${DEMO_STAFF_DOMAIN}` : demoContactEmail(...event.with);
  const id = `demo-event-${mailbox}-${event.key}`;
  return {
    id,
    iCalUId: `${id}@calendar.cu-demo.test`,
    type: 'singleInstance',
    subject: event.subject,
    start: utc(start),
    end: utc(start + event.minutes * 60_000),
    location: { displayName: event.location },
    organizer: person(mailbox),
    attendees: [{ ...person(guest), type: 'required' }],
    isCancelled: event.cancelledLater === true && read > 1,
    sensitivity: event.sensitivity ?? 'normal',
    categories: [],
    lastModifiedDateTime: now.toISOString(),
  };
}

export class DemoCalendar {
  private readonly reads = new Map<string, number>();

  /** Answers a calendarView read for the banker the token was issued to, or null for other URLs. */
  respond = (url: string, init: RequestInit | undefined, now: Date): Response | null => {
    if (!url.startsWith(CALENDAR_VIEW)) {
      return null;
    }
    const mailbox = mailboxOf(new Headers(init?.headers));
    if (!mailbox) {
      return new Response('Unauthorized', { status: 401 });
    }
    const read = (this.reads.get(mailbox) ?? 0) + 1;
    this.reads.set(mailbox, read);
    const user = DEMO_USERS.find((candidate) => candidate.email === mailbox);
    const events = EVENTS_BY_USER[user?.key ?? ''] ?? [];
    return Response.json({ value: events.map((event) => toGraphEvent(mailbox, event, now, read)) });
  };
}

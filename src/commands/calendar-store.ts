import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { homeUnitOf } from '../auth/sight.ts';
import { keepNotes } from '../domain/after-meeting.ts';
import { emailDomain } from '../domain/normalize.ts';
import { isExcluded, loadExclusions, matchContacts, outsideAddresses } from '../mail/match.ts';
import type { Exclusions } from '../mail/match.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { insertActivity } from './activity-store.ts';
import type { AuditEntry } from './gateway.ts';
import { PRIVATE_CATEGORY, linkContacts } from './mail-store.ts';
import { updateRow } from './shared.ts';
import type { CalendarEventInput } from './calendar.ts';

export type EventSkip =
  | 'event_private'
  | 'event_crm_private'
  | 'event_excluded'
  | 'event_sensitive'
  | 'event_internal'
  | 'event_no_contact';

export type CalendarContext = {
  db: DatabaseSync;
  actor: Actor;
  now: string;
  connectionId: string;
  userId: string;
  mailbox: string;
  staffDomains: string[];
};

type State = CalendarContext & {
  ownDomains: Set<string>;
  exclusions: Exclusions;
  related: AuditEntry[];
  skipped: Map<string, number>;
};

export type WindowResult = {
  stored: number;
  moved: number;
  cancelled: number;
  skipped: number;
  related: AuditEntry[];
};

type Existing = {
  id: string;
  activity_id: string | null;
  last_modified: string;
  start_at: string;
  cancelled: number;
};

const HIDDEN_REASON = 'Marked private in Outlook';
const PRIVATE_SENSITIVITIES = ['private', 'confidential'];

function skipReasonOf(state: State, event: CalendarEventInput): EventSkip | null {
  if (PRIVATE_SENSITIVITIES.includes(event.sensitivity)) {
    return 'event_private';
  }
  if (event.categories.some((name) => name.trim().toLowerCase() === PRIVATE_CATEGORY)) {
    return 'event_crm_private';
  }
  const addresses = addressesOf(state, event);
  if (isExcluded(state.exclusions, addresses)) {
    return 'event_excluded';
  }
  if (sensitiveReason(`${event.subject}\n${event.location ?? ''}`)) {
    return 'event_sensitive';
  }
  return addresses.length ? null : 'event_internal';
}

/** The organizer and attendees that are not the credit union's own, once each. */
function addressesOf(state: State, event: CalendarEventInput): string[] {
  return outsideAddresses({ from: event.organizer, to: event.attendees, cc: [] }, state.ownDomains);
}

function countSkip(state: State, event: CalendarEventInput, reason: EventSkip): void {
  const key = `${event.start.slice(0, 10)}|${reason}`;
  state.skipped.set(key, (state.skipped.get(key) ?? 0) + 1);
}

function existingRow(state: State, uid: string): Existing | undefined {
  return state.db
    .prepare(
      `SELECT id, activity_id, last_modified, start_at, cancelled FROM calendar_events
       WHERE connection_id = ? AND ical_uid = ?`,
    )
    .get(state.connectionId, uid) as Existing | undefined;
}

function contactNames(db: DatabaseSync, contactIds: string[]): string[] {
  const lookup = db.prepare('SELECT display_name FROM contacts WHERE id = ?');
  return contactIds.map((id) => (lookup.get(id) as { display_name: string }).display_name);
}

/** Subject, time, place and the matched people's names. Never the body or a join link. */
function activityValues(state: State, event: CalendarEventInput, contacts: string[]) {
  const lines = [`With: ${contactNames(state.db, contacts).join(', ')}`];
  if (event.location) {
    lines.push(`Location: ${event.location}`);
  }
  const minutes = Math.round((Date.parse(event.end) - Date.parse(event.start)) / 60_000);
  return {
    occurred_at: event.start,
    subject: event.subject || 'Meeting',
    body: lines.join('\n'),
    duration_minutes: Math.max(0, minutes),
  };
}

function sharedActivity(state: State, uid: string): string | null {
  const row = state.db
    .prepare(
      'SELECT activity_id FROM calendar_events WHERE ical_uid = ? AND activity_id IS NOT NULL',
    )
    .get(uid) as { activity_id: string } | undefined;
  return row?.activity_id ?? null;
}

function createActivity(state: State, event: CalendarEventInput, contacts: string[]): string {
  const known = sharedActivity(state, event.uid);
  if (known) {
    return known;
  }
  const values = activityValues(state, event, contacts);
  const id = insertActivity(state.db, state.actor, state.now, {
    kind: 'meeting',
    occurredAt: values.occurred_at,
    subject: values.subject,
    body: values.body,
    durationMinutes: values.duration_minutes,
    origin: 'outlook',
    linkSource: 'participant',
    unitId: homeUnitOf(state.db, state.userId),
    targets: { contactId: contacts[0] },
  });
  state.related.push({
    recordType: 'activity',
    recordId: id,
    before: null,
    after: { id, kind: 'meeting', origin: 'outlook' },
  });
  return id;
}

function insertRow(state: State, event: CalendarEventInput, activityId: string): void {
  const id = randomUUID();
  state.db
    .prepare(
      `INSERT INTO calendar_events
         (id, connection_id, ical_uid, graph_event_id, activity_id, start_at, end_at,
          last_modified, cancelled, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`,
    )
    .run(
      id,
      state.connectionId,
      event.uid,
      event.graphIdHash,
      activityId,
      event.start,
      event.end,
      event.lastModified,
      state.now,
      state.now,
    );
  state.related.push({
    recordType: 'calendar_event',
    recordId: id,
    before: null,
    after: { id, activity_id: activityId, cancelled: 0 },
  });
}

/** A changed event moves or renames its activity and its row; an unchanged one writes nothing. */
function updateMatched(
  state: State,
  event: CalendarEventInput,
  existing: Existing,
  contacts: string[],
): boolean {
  if (existing.last_modified === event.lastModified && existing.cancelled === 0) {
    return false;
  }
  if (existing.activity_id) {
    const fresh = activityValues(state, event, contacts);
    const held = state.db
      .prepare(`SELECT ${SIGHT_CHECKED} body FROM activities WHERE id = ?`)
      .get(existing.activity_id) as { body: string | null } | undefined;
    const body = keepNotes(held?.body ?? null, fresh.body);
    updateRow(state.db, 'activities', existing.activity_id, state.now, { ...fresh, body });
  }
  updateRow(state.db, 'calendar_events', existing.id, state.now, {
    start_at: event.start,
    end_at: event.end,
    last_modified: event.lastModified,
    cancelled: 0,
  });
  state.related.push({
    recordType: 'calendar_event',
    recordId: existing.id,
    before: { id: existing.id, start_at: existing.start_at, cancelled: existing.cancelled },
    after: { id: existing.id, start_at: event.start, cancelled: 0 },
  });
  return true;
}

function markCancelled(state: State, row: { id: string; cancelled: number }): boolean {
  if (row.cancelled === 1) {
    return false;
  }
  updateRow(state.db, 'calendar_events', row.id, state.now, { cancelled: 1 });
  state.related.push({
    recordType: 'calendar_event',
    recordId: row.id,
    before: { id: row.id, cancelled: 0 },
    after: { id: row.id, cancelled: 1 },
  });
  return true;
}

/** An event that became private after it was logged hides its activity; the row stays. */
function hideLogged(state: State, uid: string): void {
  const logged = state.db
    .prepare(
      `SELECT a.id FROM calendar_events e JOIN activities a ON a.id = e.activity_id
       WHERE e.connection_id = ? AND e.ical_uid = ? AND a.hidden_at IS NULL`,
    )
    .get(state.connectionId, uid) as { id: string } | undefined;
  if (!logged) {
    return;
  }
  updateRow(state.db, 'activities', logged.id, state.now, {
    hidden_at: state.now,
    hidden_by: state.actor.id,
    hidden_reason: HIDDEN_REASON,
  });
  state.related.push({
    recordType: 'activity',
    recordId: logged.id,
    before: { id: logged.id, hidden_at: null },
    after: { id: logged.id, hidden_reason: HIDDEN_REASON },
  });
}

type Tally = { stored: number; moved: number; cancelled: number };

function handleEvent(state: State, event: CalendarEventInput, tally: Tally): void {
  const existing = existingRow(state, event.uid);
  if (event.cancelled) {
    tally.cancelled += existing && markCancelled(state, existing) ? 1 : 0;
    return;
  }
  const reason = skipReasonOf(state, event);
  if (reason) {
    countSkip(state, event, reason);
    hideLogged(state, event.uid);
    return;
  }
  const contacts = matchContacts(state.db, addressesOf(state, event));
  if (!contacts.length) {
    countSkip(state, event, 'event_no_contact');
    return;
  }
  if (existing) {
    tally.moved += updateMatched(state, event, existing, contacts) ? 1 : 0;
    return;
  }
  const activityId = createActivity(state, event, contacts);
  insertRow(state, event, activityId);
  linkContacts(state, activityId, contacts);
  tally.stored += 1;
}

/** Rows inside the window that Microsoft no longer returns were deleted by the banker: cancelled. */
function cancelMissing(state: State, window: { start: string; end: string }, seen: Set<string>) {
  const rows = state.db
    .prepare(
      `SELECT id, ical_uid, cancelled FROM calendar_events
       WHERE connection_id = ? AND cancelled = 0 AND start_at >= ? AND start_at <= ?`,
    )
    .all(state.connectionId, window.start, window.end) as {
    id: string;
    ical_uid: string;
    cancelled: number;
  }[];
  return rows.filter((row) => !seen.has(row.ical_uid) && markCancelled(state, row)).length;
}

/**
 * Skip counts of calendar events are rewritten at every full read, keyed by the event's day, so
 * reading the same window again never counts an event twice. Nothing about them is kept.
 */
function rewriteSkipCounts(state: State, windowStart: string): void {
  state.db
    .prepare(
      `DELETE FROM mail_skip_counts WHERE connection_id = ? AND reason LIKE 'event\\_%' ESCAPE '\\'
       AND day >= ?`,
    )
    .run(state.connectionId, windowStart.slice(0, 10));
  const insert = state.db.prepare(
    'INSERT INTO mail_skip_counts (connection_id, day, reason, count) VALUES (?, ?, ?, ?)',
  );
  for (const [key, count] of state.skipped) {
    const [day, reason] = key.split('|') as [string, string];
    insert.run(state.connectionId, day, reason, count);
  }
}

/** Decides and stores a whole window read: one banker's calendar, nothing else. */
export function storeWindow(
  context: CalendarContext,
  events: CalendarEventInput[],
  window: { start: string; end: string },
): WindowResult {
  const state: State = {
    ...context,
    ownDomains: new Set([...context.staffDomains, emailDomain(context.mailbox)]),
    exclusions: loadExclusions(context.db, context.userId),
    related: [],
    skipped: new Map(),
  };
  const tally: Tally = { stored: 0, moved: 0, cancelled: 0 };
  for (const event of events) {
    handleEvent(state, event, tally);
  }
  tally.cancelled += cancelMissing(state, window, new Set(events.map((event) => event.uid)));
  rewriteSkipCounts(state, window.start);
  const skipped = [...state.skipped.values()].reduce((sum, count) => sum + count, 0);
  return { ...tally, skipped, related: state.related };
}

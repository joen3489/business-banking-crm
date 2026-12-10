import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import { storeWindow } from './calendar-store.ts';
import { WRITERS, idField, outcome, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

/** The system actor of `src/commands/mail.ts`; only it may store calendar events. */
const SYSTEM_MAIL = 'system:mail';

const personSchema = z.strictObject({ address: z.string().max(320), name: z.string().nullable() });

export const calendarEventSchema = z.strictObject({
  uid: z.string().min(1).max(600),
  graphIdHash: z.string().length(64),
  subject: z.string().max(500),
  location: z.string().max(200).nullable(),
  start: z.string().min(1),
  end: z.string().min(1),
  lastModified: z.string().min(1),
  organizer: personSchema.nullable(),
  attendees: z.array(personSchema).max(500),
  sensitivity: z.string().max(40),
  categories: z.array(z.string().max(200)).max(100),
  cancelled: z.boolean(),
});

export type CalendarEventInput = z.infer<typeof calendarEventSchema>;

type ConnectionRow = Row & { user_id: string; mailbox: string; status: string };

function activeConnection(db: DatabaseSync, id: string): ConnectionRow {
  const row = db.prepare('SELECT * FROM mail_connections WHERE id = ?').get(id) as
    ConnectionRow | undefined;
  if (!row) {
    throw new AppError(404, 'Outlook connection not found');
  }
  if (row.status !== 'active') {
    throw new AppError(409, 'The Outlook connection is not active');
  }
  return row;
}

const storeSchema = z.strictObject({
  connectionId: idField,
  /** The window that was read in full: events inside it that Microsoft no longer returns are cancelled. */
  windowStart: z.string().min(1),
  windowEnd: z.string().min(1),
  events: z.array(calendarEventSchema).max(2000),
  staffDomains: z.array(z.string().max(255)).max(100),
});

/**
 * Stores one full read of a banker's calendar window as the system actor. The audited outcome holds
 * counts and ids only: never a subject, an address or a place.
 */
export const calendarStoreEvents = defineCommand({
  schema: storeSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== SYSTEM_MAIL) {
      throw new AppError(403, 'Only mail sync stores calendar events');
    }
    const connection = activeConnection(db, input.connectionId);
    const window = { start: input.windowStart, end: input.windowEnd };
    const context = {
      db,
      actor,
      now,
      connectionId: connection.id,
      userId: connection.user_id,
      mailbox: connection.mailbox,
      staffDomains: input.staffDomains,
    };
    const { related, ...counts } = storeWindow(context, input.events, window);
    updateRow(db, 'mail_connections', connection.id, now, {
      calendar_synced_at: now,
      calendar_error: null,
    });
    const after = { id: connection.id, version: connection.version + 1, ...counts };
    return { ...outcome('calendar_sync', connection.id, null, after), related };
  },
});

/** Notes that calendar could not be read: permission not granted (`denied`) or another error. */
export const calendarNoteProblem = defineCommand({
  schema: z.strictObject({
    connectionId: idField,
    denied: z.boolean(),
    message: z.string().trim().min(1).max(300),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== SYSTEM_MAIL) {
      throw new AppError(403, 'Only mail sync records calendar problems');
    }
    const connection = activeConnection(db, input.connectionId);
    updateRow(db, 'mail_connections', connection.id, now, {
      calendar_error: input.message,
      ...(input.denied ? { calendar_denied_at: now } : {}),
    });
    const after = { id: connection.id, version: connection.version + 1, denied: input.denied };
    return { ...outcome('calendar_problem', connection.id, null, after), skipAudit: !input.denied };
  },
});

export const calendarCommands = {
  'calendar.storeEvents': calendarStoreEvents,
  'calendar.noteProblem': calendarNoteProblem,
};

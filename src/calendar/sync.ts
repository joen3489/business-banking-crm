import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { MAIL_ACTOR } from '../commands/mail.ts';
import { ScopeNotGrantedError, accessTokenFor } from '../mail/access-token.ts';
import type { MailDeps } from '../mail/access-token.ts';
import { CALENDAR_SCOPE } from '../mail/consent.ts';
import { GraphHttpError } from '../mail/graph.ts';
import type { GraphAuth } from '../mail/graph.ts';
import { readCalendarWindow, windowAround } from './graph.ts';

export type CalendarDeps = MailDeps & { staffDomains: string[]; clock?: () => Date };

/** Calendar is on when the deps say so, else when `CRM_MS_CALENDAR=1`. */
export function calendarOn(deps: { calendar?: boolean }): boolean {
  return deps.calendar ?? process.env.CRM_MS_CALENDAR === '1';
}

type Connection = { connected_at: string; calendar_denied_at: string | null };

/** Microsoft refused the permission after the banker last connected: wait for a reconnect. */
function waitingForReconnect(db: DatabaseSync, connectionId: string): boolean {
  const row = db
    .prepare('SELECT connected_at, calendar_denied_at FROM mail_connections WHERE id = ?')
    .get(connectionId) as Connection | undefined;
  return Boolean(row?.calendar_denied_at && row.calendar_denied_at >= row.connected_at);
}

function noteProblem(db: DatabaseSync, connectionId: string, denied: boolean, message: string) {
  runCommand(db, MAIL_ACTOR, {
    command: 'calendar.noteProblem',
    idempotencyKey: randomUUID(),
    input: { connectionId, denied, message },
  });
}

/** A calendar token asks for the calendar scope only; a banker who has not agreed gets `null`. */
async function calendarAuth(
  db: DatabaseSync,
  connectionId: string,
  deps: MailDeps,
): Promise<GraphAuth | null> {
  const options = { scope: `${CALENDAR_SCOPE} offline_access`, pauseOnReauth: false };
  const renew = async () => (await accessTokenFor(db, connectionId, deps, options)).accessToken;
  try {
    return { fetch: deps.fetch, accessToken: await renew(), renew };
  } catch (error) {
    if (error instanceof ScopeNotGrantedError) {
      return null;
    }
    throw error;
  }
}

const DENIED_MESSAGE = 'Reconnect Outlook to turn on calendar';

/**
 * Reads the banker's calendar window (30 days back, 60 ahead) in full and stores it. Microsoft
 * refusing the permission is noted, not a failure: mail keeps running. Throttling and token
 * problems propagate to the runner like any mail request.
 */
export async function syncCalendar(
  db: DatabaseSync,
  connectionId: string,
  deps: CalendarDeps,
): Promise<void> {
  if (waitingForReconnect(db, connectionId)) {
    return;
  }
  const auth = await calendarAuth(db, connectionId, deps);
  if (!auth) {
    noteProblem(db, connectionId, true, DENIED_MESSAGE);
    return;
  }
  const window = windowAround(deps.clock?.() ?? new Date());
  try {
    const events = await readCalendarWindow(auth, window);
    runCommand(db, MAIL_ACTOR, {
      command: 'calendar.storeEvents',
      idempotencyKey: randomUUID(),
      input: {
        connectionId,
        windowStart: window.start,
        windowEnd: window.end,
        events,
        staffDomains: deps.staffDomains,
      },
    });
  } catch (error) {
    if (!(error instanceof GraphHttpError)) {
      throw error;
    }
    const denied = error.status === 403;
    noteProblem(db, connectionId, denied, denied ? DENIED_MESSAGE : error.message);
  }
}

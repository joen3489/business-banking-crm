import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { requireRow } from './shared.ts';
import type { Row } from './shared.ts';

export type MeetingActivity = Row & {
  kind: string;
  origin: string;
  subject: string | null;
  body: string | null;
  hidden_at: string | null;
};

/** What a save is about: the Outlook meeting, if any, the deal, and the company they sit under. */
export type Target = {
  activity: MeetingActivity | null;
  dealId: string | null;
  companyId: string;
};

type Wanted = { activityId: string | null; dealId: string | null; companyId: string | null };

/**
 * Whether the meeting is on the actor's own Outlook calendar. Admins may use any. Another banker's
 * connection is never enough, so a meeting on someone else's calendar reads as not found.
 */
export function onOwnCalendar(db: DatabaseSync, actor: Actor, activityId: string): boolean {
  if (actor.role === 'admin') {
    return true;
  }
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} 1 FROM calendar_events e
       JOIN mail_connections c ON c.id = e.connection_id
       WHERE e.activity_id = ? AND c.user_id = ?`,
    )
    .get(activityId, actor.id);
  return row !== undefined;
}

type LinkedIds = { company_id: string | null; deal_id: string | null };

/** The company and the one open deal an Outlook meeting is linked to. */
function linkedWork(
  db: DatabaseSync,
  activityId: string,
): { companyId: string | null; dealId: string | null } {
  const rows = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} l.company_id, l.deal_id FROM activity_links l
       LEFT JOIN deals d ON d.id = l.deal_id
       WHERE l.activity_id = ? AND (l.deal_id IS NULL OR d.status = 'open')`,
    )
    .all(activityId) as LinkedIds[];
  const deals = rows.filter((row) => row.deal_id);
  return {
    companyId: rows.find((row) => row.company_id)?.company_id ?? null,
    dealId: deals.length === 1 ? deals[0]!.deal_id : null,
  };
}

function outlookMeeting(db: DatabaseSync, actor: Actor, id: string): MeetingActivity {
  const activity = requireRow<MeetingActivity>(db, 'activities', id, 'Meeting');
  if (activity.origin !== 'outlook' || activity.kind !== 'meeting' || activity.hidden_at) {
    throw new AppError(404, 'Meeting not found');
  }
  if (!onOwnCalendar(db, actor, id)) {
    throw new AppError(404, 'Meeting not found');
  }
  return activity;
}

function companyOfDeal(db: DatabaseSync, dealId: string): string {
  return requireRow<Row & { company_id: string }>(db, 'deals', dealId, 'Deal').company_id;
}

/** The records a save is for, each read through the actor's sight. A meeting names its own deal and company. */
export function resolveTarget(db: DatabaseSync, actor: Actor, wanted: Wanted): Target {
  const activity = wanted.activityId ? outlookMeeting(db, actor, wanted.activityId) : null;
  const linked = activity ? linkedWork(db, activity.id) : { companyId: null, dealId: null };
  const dealId = wanted.dealId ?? linked.dealId;
  const companyId = dealId ? companyOfDeal(db, dealId) : (wanted.companyId ?? linked.companyId);
  if (!companyId) {
    throw new AppError(400, 'Choose the company or deal this meeting was about');
  }
  requireRow<Row>(db, 'companies', companyId, 'Company');
  return { activity, dealId, companyId };
}

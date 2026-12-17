import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { ALL_STAFF, WRITERS, idField, requireRow } from './shared.ts';
import { userSeesUnit } from './tasks.ts';

/** The kinds a colleague can be told about: what a banker wrote, never a logged email. */
const NOTIFIABLE = ['call', 'meeting', 'note'];
const MAX_PEOPLE = 20;

/** The field `activity.log` takes for "Notify a colleague": the people to tell, none by default. */
export const notifyFields = {
  notifyUserIds: z.array(idField).max(MAX_PEOPLE).default([]),
};

type ActivityHead = { id: string; kind: string; unit_id: string };
type UserHead = { id: string; display_name: string; status: string };
type NoticeRow = { id: string; activity_id: string; user_id: string; seen_at: string | null };

function requireColleague(db: DatabaseSync, actor: Actor, userId: string, unitId: string) {
  const user = requireRow<UserHead>(db, 'users', userId, 'Colleague');
  if (user.id === actor.id) {
    throw new AppError(400, 'You cannot notify yourself');
  }
  if (user.status === 'disabled') {
    throw new AppError(409, `${user.display_name} is no longer active`);
  }
  if (!userSeesUnit(db, user.id, unitId)) {
    throw new AppError(400, `${user.display_name} cannot see this record, so they cannot be told`);
  }
}

/**
 * Tells each person about the activity: one notice row each, shown in their "For you" list on
 * Today and in their digest. A person already told is skipped. Every person must see the
 * activity's team, the same rule as reassigning a task. Returns an audit entry per new notice.
 */
export function noticeEntries(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  activityId: string,
  userIds: readonly string[],
): AuditEntry[] {
  if (userIds.length === 0) {
    return [];
  }
  const activity = requireRow<ActivityHead>(db, 'activities', activityId, 'Activity');
  if (!NOTIFIABLE.includes(activity.kind)) {
    throw new AppError(400, 'Only a call, meeting or note can be sent to a colleague');
  }
  const insert = db.prepare(
    `${SIGHT_CHECKED} INSERT OR IGNORE INTO activity_notices (id, activity_id, user_id, sent_by, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  return [...new Set(userIds)].flatMap((userId) => {
    requireColleague(db, actor, userId, activity.unit_id);
    const id = randomUUID();
    if (insert.run(id, activity.id, userId, actor.id, now).changes === 0) {
      return [];
    }
    const after = db
      .prepare(`SELECT ${SIGHT_CHECKED} * FROM activity_notices WHERE id = ?`)
      .get(id) as NoticeRow;
    return [{ recordType: 'activity_notice', recordId: id, before: null, after }];
  });
}

/** "Notify a colleague" on an activity already logged. */
const notify = defineCommand({
  schema: z.strictObject({
    activityId: idField,
    userIds: z.array(idField).min(1, 'Choose someone to notify').max(MAX_PEOPLE),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const entries = noticeEntries(db, actor, now, input.activityId, input.userIds);
    if (entries.length === 0) {
      throw new AppError(409, 'Everyone you chose has already been told about this');
    }
    const [first, ...rest] = entries as [AuditEntry, ...AuditEntry[]];
    return {
      ...first,
      result: { id: input.activityId, version: 1, notified: entries.length },
      related: rest,
    };
  },
});

/**
 * Clears the person's own notices once they open the activity or a record it is linked to. The
 * server runs it after the page was answered; like a record view it writes no audit row.
 */
const markSeen = defineCommand({
  schema: z.strictObject({ noticeIds: z.array(idField).min(1).max(200) }),
  roles: ALL_STAFF,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    const update = db.prepare(
      `${SIGHT_CHECKED} UPDATE activity_notices SET seen_at = ?
       WHERE id = ? AND user_id = ? AND seen_at IS NULL`,
    );
    const cleared = input.noticeIds.reduce(
      (total, id) => total + Number(update.run(now, id, actor.id).changes),
      0,
    );
    return {
      recordType: 'activity_notice',
      recordId: input.noticeIds[0]!,
      before: null,
      after: null,
      result: { id: input.noticeIds[0]!, version: 1, cleared },
      skipAudit: true,
    };
  },
});

export const activityNoticeCommands: CommandRegistry = {
  'activity.notify': notify,
  'activityNotice.markSeen': markSeen,
};

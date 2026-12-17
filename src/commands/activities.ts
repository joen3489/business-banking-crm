import { noticeEntries, notifyFields } from './activity-notices.ts';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED, requireManages } from '../auth/scope.ts';
import { CALL_OUTCOMES, vocabField } from '../domain/vocab.ts';
import { CALL_TYPE_KEYS, defaultCallType } from '../domain/call-types.ts';
import { AppError } from '../errors.ts';
import { unitVisible } from '../auth/sight.ts';
import { isLinkVisible } from '../mail/message-access.ts';
import { followUpEntries, followUpFields } from './follow-up.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry, HandlerOutcome } from './gateway.ts';
import {
  insertActivity,
  linkActivity,
  linkAudit,
  linkImplied,
  explicitTargets,
} from './activity-store.ts';
import {
  MANAGERS,
  WRITERS,
  idField,
  optionalCount,
  optionalId,
  optionalText,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row, Value } from './shared.ts';

type ActivityRow = Row & {
  kind: string;
  origin: string;
  created_by: string;
  hidden_at: string | null;
  hidden_by: string | null;
  hidden_reason: string | null;
  unit_id: string;
};

type LinkRow = { id: string; activity_id: string };

export {
  LINK_KINDS,
  insertActivity,
  linkActivity,
  linkAudit,
  linkImplied,
} from './activity-store.ts';
export type {
  LinkKey,
  LinkSource,
  LinkTargets,
  NewActivity,
  ActivityOrigin,
} from './activity-store.ts';

const DATE_OR_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z?)?$/;

/** A date (noon UTC) or a date and time (UTC unless it ends in Z already) as an ISO timestamp. */
function toIso(text: string): string | null {
  const full =
    text.length === 10 ? `${text}T12:00:00.000Z` : text.endsWith('Z') ? text : `${text}Z`;
  const date = new Date(full);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const occurredAtField = z
  .string()
  .trim()
  .regex(DATE_OR_TIME, 'must be a date or a date and time')
  .refine((text) => toIso(text) !== null, 'must be a real date')
  .transform((text) => toIso(text)!)
  .nullish()
  .transform((value) => value ?? null);

const directionField = z
  .enum(['inbound', 'outbound'])
  .nullish()
  .transform((value) => value ?? null);
const outcomeField = vocabField(CALL_OUTCOMES)
  .nullish()
  .transform((value) => value ?? null);

const callTypeField = z
  .enum(CALL_TYPE_KEYS)
  .nullish()
  .transform((value) => value ?? null);

const detailFields = {
  occurredAt: occurredAtField,
  subject: optionalText(200),
  body: optionalText(20000),
  direction: directionField,
  callOutcome: outcomeField,
  callType: callTypeField,
  durationMinutes: optionalCount,
};

type Details = {
  direction: string | null;
  callOutcome: string | null;
  callType: string | null;
  durationMinutes: number | null;
};

/** Direction and outcome belong to calls; a duration and a call type to calls and meetings. */
function checkKindFields(kind: string, details: Details): void {
  if (kind !== 'call' && (details.direction || details.callOutcome)) {
    throw new AppError(400, 'Direction and outcome are only for calls');
  }
  if (kind === 'note' && (details.durationMinutes !== null || details.callType !== null)) {
    throw new AppError(400, 'A note has no duration or call type');
  }
}

const logSchema = z
  .strictObject({
    kind: z.enum(['call', 'meeting', 'note']),
    ...detailFields,
    companyId: optionalId,
    contactId: optionalId,
    dealId: optionalId,
    loanId: optionalId,
    referralSourceId: optionalId,
    eventId: optionalId,
    ...followUpFields,
    ...notifyFields,
  })
  .refine((input) => input.subject || input.body, {
    message: 'Enter a subject or some notes',
    path: ['subject'],
  })
  .refine(
    (input) =>
      input.companyId || input.contactId || input.dealId || input.loanId || input.referralSourceId,
    {
      message: 'Link the activity to at least one record',
      path: ['companyId'],
    },
  );

export const activityLog = defineCommand({
  schema: logSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now, registry, sight }) => {
    checkKindFields(input.kind, input);
    // A call or meeting with no type chosen takes the fixed rule from the records it is logged on.
    const callType =
      input.kind === 'note' ? null : (input.callType ?? defaultCallType(db, sight, input));
    const id = insertActivity(db, actor, now, {
      ...input,
      callType,
      targets: input,
      linkSource: 'manual',
    });
    const after = requireRow<Row>(db, 'activities', id, 'Activity');
    const tasks = followUpEntries({ db, actor, now, registry }, input);
    const notices = noticeEntries(db, actor, now, id, input.notifyUserIds);
    return {
      ...outcome('activity', id, null, after),
      related: [...linkAudit(db, id), ...tasks, ...notices],
    };
  },
});

const updateSchema = z
  .strictObject({ id: idField, ...detailFields })
  .refine((input) => input.subject || input.body, {
    message: 'Enter a subject or some notes',
    path: ['subject'],
  });

export const activityUpdate = defineCommand({
  schema: updateSchema,
  roles: WRITERS,
  currentVersion: versionOf('activities'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<ActivityRow>(db, 'activities', input.id, 'Activity');
    if (before.origin !== 'manual') {
      throw new AppError(409, 'Only activities logged by hand can be edited');
    }
    const isManager = (MANAGERS as readonly string[]).includes(actor.role);
    if (before.created_by !== actor.id && !isManager) {
      throw new AppError(403, 'Only the author or a manager can edit this activity');
    }
    checkKindFields(before.kind, input);
    const values: Record<string, Value> = {
      subject: input.subject,
      body: input.body,
      direction: input.direction,
      call_outcome: input.callOutcome,
      duration_minutes: input.durationMinutes,
    };
    if (input.occurredAt) {
      values.occurred_at = input.occurredAt;
    }
    if (input.callType) {
      values.call_type = input.callType;
    }
    updateRow(db, 'activities', input.id, now, values);
    return reload(db, 'activities', 'activity', input.id, before);
  },
});

const linkSchema = z.strictObject({
  id: idField,
  companyId: optionalId,
  contactId: optionalId,
  dealId: optionalId,
  loanId: optionalId,
  referralSourceId: optionalId,
});

function linkOutcome(db: DatabaseSync, activityId: string, linkIds: string[]): HandlerOutcome {
  const activity = requireRow<Row>(db, 'activities', activityId, 'Activity');
  const rows = linkAudit(db, activityId).filter((entry) => linkIds.includes(entry.recordId));
  const [first, ...rest] = rows;
  return {
    ...first!,
    related: rest,
    result: { id: activityId, version: activity.version },
  };
}

export const activityLink = defineCommand({
  schema: linkSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now, sight }) => {
    const activity = requireRow<ActivityRow>(db, 'activities', input.id, 'Activity');
    // Seen only through the own-mailbox exception: linking could hand the email to another team.
    if (!unitVisible(sight, activity.unit_id)) {
      throw new AppError(404, 'Activity not found');
    }
    const chosen = explicitTargets(input);
    if (chosen.length !== 1) {
      throw new AppError(400, 'Choose exactly one record to link');
    }
    const [key, recordId] = chosen[0]!;
    const linkId = linkActivity(db, actor, now, input.id, key, recordId, 'manual');
    if (!linkId) {
      throw new AppError(409, 'This activity is already linked to that record');
    }
    const implied = linkImplied(db, actor, now, input.id, key, recordId);
    return linkOutcome(db, input.id, [linkId, ...implied]);
  },
});

export const activityUnlink = defineCommand({
  schema: z.strictObject({ id: idField, linkId: idField }),
  roles: WRITERS,
  handler: ({ db, input, sight }) => {
    const activity = requireRow<Row>(db, 'activities', input.id, 'Activity');
    const link = db
      .prepare(`SELECT ${SIGHT_CHECKED} * FROM activity_links WHERE id = ? AND activity_id = ?`)
      .get(input.linkId, input.id) as (LinkRow & Record<string, string | null>) | undefined;
    // A link to a deal or loan the actor cannot see is not there for them.
    if (!link || !isLinkVisible(db, sight, link)) {
      throw new AppError(404, 'Link not found');
    }
    const count = db
      .prepare(`SELECT ${SIGHT_CHECKED} count(*) AS n FROM activity_links WHERE activity_id = ?`)
      .get(input.id) as { n: number };
    if (count.n <= 1) {
      throw new AppError(409, 'An activity needs at least one link; hide it instead');
    }
    db.prepare(`DELETE ${SIGHT_CHECKED} FROM activity_links WHERE id = ?`).run(input.linkId);
    return {
      recordType: 'activity_link',
      recordId: link.id,
      before: link,
      after: null,
      result: { id: input.id, version: activity.version },
    };
  },
});

/** Logged mail keeps its subject and body out of the audit log: only ids, version and hide fields. */
function hideAudit(db: DatabaseSync, id: string, before: ActivityRow): HandlerOutcome {
  const pick = (row: ActivityRow) => ({
    id: row.id,
    version: row.version,
    hidden_at: row.hidden_at,
    hidden_by: row.hidden_by,
    hidden_reason: row.hidden_reason,
  });
  const after = requireRow<ActivityRow>(db, 'activities', id, 'Activity');
  if (before.origin === 'manual') {
    return outcome('activity', id, before, after);
  }
  return outcome('activity', id, pick(before), pick(after));
}

export const activityHide = defineCommand({
  schema: z.strictObject({ id: idField, reason: z.string().trim().min(1).max(500) }),
  roles: WRITERS,
  currentVersion: versionOf('activities'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<ActivityRow>(db, 'activities', input.id, 'Activity');
    if (before.hidden_at) {
      throw new AppError(409, 'This activity is already hidden');
    }
    updateRow(db, 'activities', input.id, now, {
      hidden_at: now,
      hidden_by: actor.id,
      hidden_reason: input.reason,
    });
    return hideAudit(db, input.id, before);
  },
});

export const activityUnhide = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('activities'),
  handler: ({ db, input, now, sight }) => {
    const before = requireRow<ActivityRow>(db, 'activities', input.id, 'Activity');
    requireManages(sight, before.unit_id);
    if (!before.hidden_at) {
      throw new AppError(409, 'This activity is not hidden');
    }
    updateRow(db, 'activities', input.id, now, {
      hidden_at: null,
      hidden_by: null,
      hidden_reason: null,
    });
    return hideAudit(db, input.id, before);
  },
});

/** B5a: this module's commands, spread into the registry in index.ts. */
export const activityCommands: CommandRegistry = {
  'activity.log': activityLog,
  'activity.update': activityUpdate,
  'activity.link': activityLink,
  'activity.unlink': activityUnlink,
  'activity.hide': activityHide,
  'activity.unhide': activityUnhide,
};

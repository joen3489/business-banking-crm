import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { configuredDateOf } from '../dates.ts';
import { FOLLOW_UP_CHOICES, followUpDue, followUpTitle } from '../domain/follow-up.ts';
import type { FollowUpChoice } from '../domain/follow-up.ts';
import { AppError } from '../errors.ts';
import { runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { idField, optionalDate, optionalText, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

const CHOICES = FOLLOW_UP_CHOICES.map(([key]) => key) as [FollowUpChoice, ...FollowUpChoice[]];

/** The optional follow-up block of a quick log: a due shortcut or date, a title, tasks to finish. */
export const followUpFields = {
  followUpWhen: z
    .enum(['custom', ...CHOICES])
    .nullish()
    .transform((value) => value ?? null),
  followUpDate: optionalDate,
  followUpTitle: optionalText(200),
  completeTaskIds: z
    .array(idField)
    .nullish()
    .transform((value) => value ?? []),
};

export type FollowUpInput = {
  followUpWhen: FollowUpChoice | 'custom' | null;
  followUpDate: string | null;
  followUpTitle: string | null;
  completeTaskIds: string[];
};

type Logged = FollowUpInput & {
  kind: string;
  subject: string | null;
  companyId: string | null;
  contactId: string | null;
  dealId: string | null;
  loanId: string | null;
  referralSourceId?: string | null;
  /** The event the logged meeting was at; the follow-up then says it came from there. */
  eventId?: string | null;
};

type Context = { db: DatabaseSync; actor: Actor; now: string; registry?: CommandRegistry };

function dueDate(input: FollowUpInput, now: string): string {
  if (input.followUpWhen === 'custom') {
    if (!input.followUpDate) {
      throw new AppError(400, 'Choose the date of the follow-up');
    }
    return input.followUpDate;
  }
  return followUpDue(input.followUpWhen!, configuredDateOf(now));
}

function nested(context: Context, command: string, input: unknown, version?: number): AuditEntry[] {
  const { db, actor, now, registry } = context;
  const done = runNested(db, actor, command, registry!, input, version, now);
  const { recordType, recordId, before, after } = done;
  return [{ recordType, recordId, before, after }, ...(done.related ?? [])];
}

function createFollowUp(context: Context, logged: Logged): AuditEntry[] {
  const fallback = logged.subject ?? `${logged.kind} follow-up`;
  return nested(context, 'task.create', {
    title: logged.followUpTitle ?? followUpTitle(fallback),
    type: 'follow_up',
    dueOn: dueDate(logged, context.now),
    ownerId: context.actor.id,
    companyId: logged.companyId,
    contactId: logged.contactId,
    dealId: logged.dealId,
    loanId: logged.loanId,
    referralSourceId: logged.referralSourceId ?? null,
    originEventId: logged.eventId ?? null,
  });
}

function completePrior(context: Context, taskIds: string[]): AuditEntry[] {
  return taskIds.flatMap((id) => {
    const task = requireRow<Row & { status: string }>(context.db, 'tasks', id, 'Task');
    return task.status === 'open' ? nested(context, 'task.complete', { id }, task.version) : [];
  });
}

/** The tasks a quick log adds or finishes, run in the log's transaction; their audit entries. */
export function followUpEntries(context: Context, logged: Logged): AuditEntry[] {
  if (!context.registry) {
    return [];
  }
  const finished = completePrior(context, logged.completeTaskIds);
  return [...(logged.followUpWhen ? createFollowUp(context, logged) : []), ...finished];
}

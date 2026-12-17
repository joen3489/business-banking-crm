import { followUpTitle } from '../domain/follow-up.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { runNested } from './gateway.ts';
import { findRow } from './shared.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import type { ProspectListRow } from './prospect-lists.ts';
import type { TaskRow } from './tasks.ts';
import type { Row } from './shared.ts';

export type EntryRow = Row & {
  list_id: string;
  contact_id: string | null;
  company_id: string | null;
  referral_source_id: string | null;
  status: string;
  next_follow_up: string | null;
  follow_up_task_id: string | null;
  note: string | null;
};

type Context = { db: DatabaseSync; actor: Actor; now: string; registry?: CommandRegistry };

function nested(context: Context, command: string, input: unknown, version?: number) {
  const { db, actor, now, registry } = context;
  if (!registry) {
    throw new AppError(500, 'Commands need the registry');
  }
  const done = runNested(db, actor, command, registry, input, version, now);
  const { recordType, recordId, before, after } = done;
  return [{ recordType, recordId, before, after }, ...(done.related ?? [])] as AuditEntry[];
}

function prospectName(db: DatabaseSync, entry: EntryRow): string {
  const sql = entry.contact_id
    ? 'SELECT display_name AS name FROM contacts WHERE id = ?'
    : entry.company_id
      ? 'SELECT legal_name AS name FROM companies WHERE id = ?'
      : 'SELECT name FROM referral_sources WHERE id = ?';
  const id = entry.contact_id ?? entry.company_id ?? entry.referral_source_id;
  return (db.prepare(sql).get(id) as { name: string }).name;
}

function openTask(db: DatabaseSync, entry: EntryRow): TaskRow | undefined {
  if (!entry.follow_up_task_id) {
    return undefined;
  }
  const task = findRow<TaskRow>(db, 'tasks', entry.follow_up_task_id);
  return task?.status === 'open' ? task : undefined;
}

export type FollowUpSync = { taskId: string | null; entries: AuditEntry[] };

/**
 * Makes the entry's one follow-up task match `date`: creates it, moves its due date, or cancels it
 * when the date is cleared. A task that was finished or cancelled is replaced by a new one. The
 * task commands run inside the caller's transaction, so their audit entries come back to be added.
 */
export function syncFollowUpTask(
  context: Context,
  list: ProspectListRow,
  entry: EntryRow,
  date: string | null,
): FollowUpSync {
  const task = openTask(context.db, entry);
  if (date === null) {
    const entries = task ? nested(context, 'task.cancel', { id: task.id }, task.version) : [];
    return { taskId: null, entries };
  }
  if (task) {
    const entries = nested(
      context,
      'task.update',
      {
        id: task.id,
        title: task.title,
        type: task.type,
        priority: (task as TaskRow & { priority: string }).priority,
        dueOn: date,
        notes: task.notes,
      },
      task.version,
    );
    return { taskId: task.id, entries };
  }
  const entries = nested(context, 'task.create', {
    title: followUpTitle(`${prospectName(context.db, entry)} (${list.name})`),
    type: 'follow_up',
    dueOn: date,
    ownerId: list.owner_user_id,
    contactId: entry.contact_id,
    companyId: entry.company_id,
    referralSourceId: entry.referral_source_id,
  });
  const created = entries[0];
  return { taskId: created?.recordId ?? null, entries };
}

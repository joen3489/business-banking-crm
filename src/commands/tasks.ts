import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor, Role } from '../auth/actor.ts';
import { SIGHT_CHECKED, canSee } from '../auth/scope.ts';
import { loadSight, unitVisible } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { configuredDateOf } from '../dates.ts';
import { followUpDue } from '../domain/follow-up.ts';
import { TASK_TYPES, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { insertActivity, linkAudit } from './activities.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import {
  ALL_STAFF,
  MANAGERS,
  idField,
  insertRow,
  optionalDate,
  optionalId,
  optionalText,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

export const TASK_PRIORITIES = ['low', 'normal', 'high'] as const;
/** Task types whose completion can be logged as a note on the linked records. */
const LOGGABLE_TYPES = ['call', 'email', 'follow_up'];

export type TaskRow = Row & {
  unit_id: string;
  title: string;
  type: string;
  status: string;
  owner_id: string | null;
  created_by: string;
  notes: string | null;
  company_id: string | null;
  contact_id: string | null;
  deal_id: string | null;
  loan_id: string | null;
  referral_source_id: string | null;
};

const isManager = (actor: Actor): boolean => (MANAGERS as readonly string[]).includes(actor.role);

type Held = { owner_id: string | null; created_by: string };

/** A task with no owner is open to the bankers and managers who can see it; analysts only read. */
const takeable = (actor: Actor, task: { owner_id: string | null }): boolean =>
  task.owner_id === null && actor.role !== 'analyst';

/**
 * Who may change, finish, cancel or reopen a task: its owner, its creator, or a manager. A task
 * with no owner (opened for an unassigned deal) is open to the team that can see it.
 */
export function mayManageTask(actor: Actor, task: Held) {
  return (
    isManager(actor) ||
    takeable(actor, task) ||
    task.owner_id === actor.id ||
    task.created_by === actor.id
  );
}

/** Who may hand a task to someone else: its owner, or a manager; anyone may take one with no owner. */
export function mayReassignTask(actor: Actor, task: { owner_id: string | null }): boolean {
  return isManager(actor) || takeable(actor, task) || task.owner_id === actor.id;
}

/** A banker takes a task with no owner for themselves; a manager assigns it to someone else. */
function requireTakesForSelf(actor: Actor, task: TaskRow, ownerId: string): void {
  if (task.owner_id === null && !isManager(actor) && ownerId !== actor.id) {
    throw new AppError(403, 'Take this task yourself; a manager assigns it to someone else');
  }
}

function requireTask(db: DatabaseSync, id: string): TaskRow {
  return requireRow<TaskRow>(db, 'tasks', id, 'Task');
}

function requireManageable(db: DatabaseSync, actor: Actor, id: string): TaskRow {
  const task = requireTask(db, id);
  if (!mayManageTask(actor, task)) {
    throw new AppError(403, 'Only the owner, the creator or a manager can change this task');
  }
  return task;
}

/** Whether this user could open work stamped with `unitId`: the rule, evaluated for them. */
export function userSeesUnit(db: DatabaseSync, userId: string, unitId: string): boolean {
  const user = db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as
    { role: Role } | undefined;
  return (
    user !== undefined &&
    unitVisible(loadSight(db, { id: userId, name: '', role: user.role }), unitId)
  );
}

/** A task must stay visible to whoever owns it and to whoever hands it over. */
function requireOwnerSees(db: DatabaseSync, sight: Sight, ownerId: string, unitId: string): void {
  if (!userSeesUnit(db, ownerId, unitId)) {
    throw new AppError(400, 'That user cannot see the work this task belongs to');
  }
  if (!unitVisible(sight, unitId)) {
    throw new AppError(400, 'You cannot hand a task to a team whose work you cannot see');
  }
}

function requireOpen(task: TaskRow): void {
  if (task.status !== 'open') {
    throw new AppError(409, 'This task is already closed; reopen it first');
  }
}

function requireActiveUser(db: DatabaseSync, id: string): void {
  const user = requireRow<Row & { status: string }>(db, 'users', id, 'Owner');
  if (user.status === 'disabled') {
    throw new AppError(409, 'That user is disabled');
  }
}

const titleField = z.string().trim().min(1, 'Enter a title').max(200);
const typeField = vocabField(TASK_TYPES);
const priorityField = z.enum(TASK_PRIORITIES);
const notesField = optionalText(5000);

type Links = {
  companyId: string | null;
  contactId: string | null;
  dealId: string | null;
  loanId: string | null;
  referralSourceId: string | null;
};

/** Every link must name a record; a deal fills in its company and a loan its borrower. */
function resolveLinks(db: DatabaseSync, input: Links): Links {
  const links = { ...input };
  if (links.contactId) {
    requireRow(db, 'contacts', links.contactId, 'Contact');
  }
  if (links.dealId) {
    const deal = requireRow<Row & { company_id: string }>(db, 'deals', links.dealId, 'Deal');
    links.companyId ??= deal.company_id;
  }
  if (links.loanId) {
    const loan = requireRow<Row & { borrower_company_id: string | null }>(
      db,
      'loans',
      links.loanId,
      'Loan',
    );
    links.companyId ??= loan.borrower_company_id;
  }
  if (links.referralSourceId) {
    requireRow(db, 'referral_sources', links.referralSourceId, 'Referral source');
  }
  if (links.companyId) {
    requireRow(db, 'companies', links.companyId, 'Company');
  }
  return links;
}

/** A key date a task was made from: its kind and day, "maturity:2027-02-06". */
const originKeyDateField = z
  .string()
  .regex(
    /^(maturity|review|tickler|company_review|anniversary):\d{4}-\d{2}-\d{2}$/,
    'Unknown key date',
  )
  .nullish()
  .transform((value) => value ?? null);

const create = defineCommand({
  schema: z.strictObject({
    title: titleField,
    type: typeField.nullish().transform((value) => value ?? 'other'),
    priority: priorityField.nullish().transform((value) => value ?? 'normal'),
    ownerId: optionalId,
    dueOn: optionalDate,
    notes: notesField,
    companyId: optionalId,
    contactId: optionalId,
    dealId: optionalId,
    loanId: optionalId,
    referralSourceId: optionalId,
    originEventId: optionalId,
    originKeyDate: originKeyDateField,
  }),
  roles: ALL_STAFF,
  handler: ({ db, actor, input, now, sight }) => {
    const ownerId = input.ownerId ?? actor.id;
    requireActiveUser(db, ownerId);
    if (input.originEventId) {
      requireRow(db, 'events', input.originEventId, 'Event');
    }
    const links = resolveLinks(db, input);
    const id = insertRow(db, 'tasks', now, {
      title: input.title,
      type: input.type,
      priority: input.priority,
      owner_id: ownerId,
      due_on: input.dueOn,
      notes: input.notes,
      company_id: links.companyId,
      contact_id: links.contactId,
      deal_id: links.dealId,
      loan_id: links.loanId,
      referral_source_id: links.referralSourceId,
      origin_event_id: input.originEventId,
      origin_key_date: input.originKeyDate,
      created_by: actor.id,
    });
    const placed = db
      .prepare(`SELECT ${SIGHT_CHECKED} unit_id FROM tasks WHERE id = ?`)
      .get(id) as {
      unit_id: string;
    };
    requireOwnerSees(db, sight, ownerId, placed.unit_id);
    return outcome('task', id, null, requireTask(db, id));
  },
});

const update = defineCommand({
  schema: z.strictObject({
    id: idField,
    title: titleField,
    type: typeField,
    priority: priorityField,
    dueOn: optionalDate,
    notes: notesField,
  }),
  roles: ALL_STAFF,
  currentVersion: versionOf('tasks'),
  handler: ({ db, actor, input, now }) => {
    const before = requireManageable(db, actor, input.id);
    requireOpen(before);
    updateRow(db, 'tasks', input.id, now, {
      title: input.title,
      type: input.type,
      priority: input.priority,
      due_on: input.dueOn,
      notes: input.notes,
    });
    return reload(db, 'tasks', 'task', input.id, before);
  },
});

function checkLoggable(actor: Actor, task: TaskRow): void {
  if (actor.role === 'analyst') {
    throw new AppError(403, 'Analysts cannot log activity');
  }
  const linked =
    task.company_id || task.contact_id || task.deal_id || task.loan_id || task.referral_source_id;
  if (!LOGGABLE_TYPES.includes(task.type) || !linked) {
    throw new AppError(
      400,
      'Only call, email and follow-up tasks linked to a record can be logged as activity',
    );
  }
}

/** The id when the viewer can see that deal or loan; a task's note never links work they cannot open. */
function seenId(db: DatabaseSync, sight: Sight, table: string, id: string | null): string | null {
  return id && canSee(db, sight, table, id) ? id : null;
}

/** A note on the task's records carrying its title and notes; returns its audit entries. */
function logCompletion(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  sight: Sight,
  task: TaskRow,
): AuditEntry[] {
  const id = insertActivity(db, actor, now, {
    kind: 'note',
    subject: task.title,
    body: task.notes,
    linkSource: 'manual',
    targets: {
      companyId: task.company_id,
      contactId: task.contact_id,
      dealId: seenId(db, sight, 'deals', task.deal_id),
      loanId: seenId(db, sight, 'loans', task.loan_id),
      referralSourceId: task.referral_source_id,
    },
  });
  const after = requireRow<Row>(db, 'activities', id, 'Activity');
  return [{ recordType: 'activity', recordId: id, before: null, after }, ...linkAudit(db, id)];
}

const complete = defineCommand({
  schema: z.strictObject({
    id: idField,
    logActivity: z
      .boolean()
      .nullish()
      .transform((value) => value === true),
  }),
  roles: ALL_STAFF,
  currentVersion: versionOf('tasks'),
  handler: ({ db, actor, input, now, sight }) => {
    const before = requireManageable(db, actor, input.id);
    requireOpen(before);
    if (input.logActivity) {
      checkLoggable(actor, before);
    }
    updateRow(db, 'tasks', input.id, now, { status: 'done', completed_at: now });
    const done = reload(db, 'tasks', 'task', input.id, before);
    return input.logActivity
      ? { ...done, related: logCompletion(db, actor, now, sight, before) }
      : done;
  },
});

const snooze = defineCommand({
  schema: z.strictObject({ id: idField, until: z.enum(['tomorrow', 'next_week']) }),
  roles: ALL_STAFF,
  currentVersion: versionOf('tasks'),
  handler: ({ db, actor, input, now }) => {
    const before = requireManageable(db, actor, input.id);
    requireOpen(before);
    updateRow(db, 'tasks', input.id, now, {
      due_on: followUpDue(input.until, configuredDateOf(now)),
    });
    return reload(db, 'tasks', 'task', input.id, before);
  },
});

const cancel = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ALL_STAFF,
  currentVersion: versionOf('tasks'),
  handler: ({ db, actor, input, now }) => {
    const before = requireManageable(db, actor, input.id);
    requireOpen(before);
    updateRow(db, 'tasks', input.id, now, { status: 'cancelled', completed_at: now });
    return reload(db, 'tasks', 'task', input.id, before);
  },
});

const reopen = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ALL_STAFF,
  currentVersion: versionOf('tasks'),
  handler: ({ db, actor, input, now }) => {
    const before = requireManageable(db, actor, input.id);
    if (before.status === 'open') {
      throw new AppError(409, 'This task is already open');
    }
    updateRow(db, 'tasks', input.id, now, { status: 'open', completed_at: null });
    return reload(db, 'tasks', 'task', input.id, before);
  },
});

const reassign = defineCommand({
  schema: z.strictObject({ id: idField, ownerId: idField }),
  roles: ALL_STAFF,
  currentVersion: versionOf('tasks'),
  handler: ({ db, actor, input, now, sight }) => {
    const before = requireTask(db, input.id);
    if (!mayReassignTask(actor, before)) {
      throw new AppError(403, 'Only the owner or a manager can reassign this task');
    }
    requireOpen(before);
    requireTakesForSelf(actor, before, input.ownerId);
    requireActiveUser(db, input.ownerId);
    requireOwnerSees(db, sight, input.ownerId, before.unit_id);
    if (before.owner_id === input.ownerId) {
      throw new AppError(409, 'That user already owns this task');
    }
    updateRow(db, 'tasks', input.id, now, { owner_id: input.ownerId });
    return reload(db, 'tasks', 'task', input.id, before);
  },
});

/** B5b: this module's commands, spread into the registry in index.ts. */
export const taskCommands: CommandRegistry = {
  'task.create': create,
  'task.update': update,
  'task.complete': complete,
  'task.reopen': reopen,
  'task.snooze': snooze,
  'task.cancel': cancel,
  'task.reassign': reassign,
};

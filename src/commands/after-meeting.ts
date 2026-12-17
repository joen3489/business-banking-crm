import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { sightOf } from '../auth/sight.ts';
import { MEETING_OUTCOMES, bodyWithNotes, noteText } from '../domain/after-meeting.ts';
import { CALL_TYPE_KEYS, defaultCallType } from '../domain/call-types.ts';
import { AppError } from '../errors.ts';
import { insertActivity, linkActivity, linkAudit, linkImplied } from './activity-store.ts';
import { resolveTarget } from './after-meeting-target.ts';
import type { Target } from './after-meeting-target.ts';
import { newPersonFields, addNewPerson, nestedStep } from './deal-person.ts';
import type { NewPerson, Steps } from './deal-person.ts';
import { followUpEntries, followUpFields } from './follow-up.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { WRITERS, optionalId, optionalText, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

const OUTCOME_KEYS = MEETING_OUTCOMES.map(([key]) => key) as [string, ...string[]];

/** Everything an undo needs to put back what one save created or changed. */
export type Receipt = {
  activity: { id: string; created: boolean; version: number; priorBody: string | null } | null;
  task: { id: string; version: number } | null;
  completed: { id: string; version: number }[];
  stage: { dealId: string; fromStageId: string; version: number } | null;
  person: { contactId: string; version: number; dealId: string | null; dealRole: string } | null;
  due: string | null;
};

const personSchema = z
  .strictObject(newPersonFields)
  .refine((person) => person.firstName || person.lastName, {
    message: 'Enter a first or last name',
    path: ['lastName'],
  });

const saveSchema = z
  .strictObject({
    activityId: optionalId,
    dealId: optionalId,
    companyId: optionalId,
    notes: optionalText(20000),
    outcome: z
      .enum(OUTCOME_KEYS)
      .nullish()
      .transform((value) => value ?? null),
    callType: z
      .enum(CALL_TYPE_KEYS)
      .nullish()
      .transform((value) => value ?? null),
    moveStage: z.boolean().default(false),
    person: personSchema.nullish().transform((value) => value ?? null),
    ...followUpFields,
  })
  .refine((input) => input.activityId || input.dealId || input.companyId, {
    message: 'Choose the company or deal this meeting was about',
    path: ['companyId'],
  })
  .refine(
    (input) =>
      input.notes ||
      input.outcome ||
      input.person ||
      input.moveStage ||
      input.followUpWhen ||
      input.completeTaskIds.length > 0,
    { message: 'Add notes, a follow-up or something else to save', path: ['notes'] },
  );

type Input = z.output<typeof saveSchema>;

function nameOf(db: DatabaseSync, target: Target): string {
  const table = target.dealId ? 'deals' : 'companies';
  const column = target.dealId ? 'name' : 'legal_name';
  const row = db
    .prepare(`SELECT ${column} AS name FROM ${table} WHERE id = ?`)
    .get(target.dealId ?? target.companyId) as { name: string };
  return row.name;
}

type Saved = { id: string; created: boolean; version: number; priorBody: string | null };

/** The notes go onto the Outlook meeting when there is one, else a new meeting on the timeline. */
function saveNotes(
  steps: Steps,
  target: Target,
  input: Input,
  contactId: string | null,
): Saved | null {
  const text = noteText(input.outcome, input.notes);
  const { db, actor, now } = steps;
  if (!text) {
    return null;
  }
  const { activity } = target;
  if (!activity) {
    const targets = { dealId: target.dealId, companyId: target.companyId, contactId };
    const id = insertActivity(db, actor, now, {
      kind: 'meeting',
      subject: `Meeting: ${nameOf(db, target)}`.slice(0, 200),
      body: text,
      callType: input.callType ?? defaultCallType(db, sightOf(db, actor), targets),
      linkSource: 'manual',
      targets,
    });
    const after = requireRow<Row>(db, 'activities', id, 'Activity');
    steps.entries.push(
      { recordType: 'activity', recordId: id, before: null, after },
      ...linkAudit(db, id),
    );
    return { id, created: true, version: after.version, priorBody: null };
  }
  updateRow(db, 'activities', activity.id, now, { body: bodyWithNotes(activity.body, text) });
  const after = requireRow<Row>(db, 'activities', activity.id, 'Activity');
  steps.entries.push({ recordType: 'activity', recordId: activity.id, before: activity, after });
  return { id: activity.id, created: false, version: after.version, priorBody: activity.body };
}

/** The meeting the person was met at gets a link to them, whatever the notes were saved on. */
function linkPerson(steps: Steps, activityId: string, contactId: string): void {
  const { db, actor, now } = steps;
  const linkId = linkActivity(db, actor, now, activityId, 'contactId', contactId, 'manual');
  if (linkId) {
    linkImplied(db, actor, now, activityId, 'contactId', contactId);
  }
}

type DealForMove = Row & { pipeline_id: string; stage_id: string };

function nextStageId(db: DatabaseSync, deal: DealForMove): string {
  const stages = db
    .prepare(
      `SELECT id FROM pipeline_stages WHERE pipeline_id = ? AND archived = 0 AND kind = 'open'
       ORDER BY position, id`,
    )
    .all(deal.pipeline_id) as { id: string }[];
  const next = stages[stages.findIndex((stage) => stage.id === deal.stage_id) + 1];
  if (!next) {
    throw new AppError(409, 'This deal is already at its last open stage');
  }
  return next.id;
}

function moveStage(steps: Steps, dealId: string | null): Receipt['stage'] {
  if (!dealId) {
    throw new AppError(400, 'Only a deal can move to its next stage');
  }
  const deal = requireRow<DealForMove>(steps.db, 'deals', dealId, 'Deal');
  const moved = nestedStep(
    steps,
    'deal.move',
    { id: dealId, stageId: nextStageId(steps.db, deal) },
    deal.version,
  );
  return { dealId, fromStageId: deal.stage_id, version: moved.version };
}

function taskReceipts(entries: AuditEntry[]) {
  const tasks = entries.filter((entry) => entry.recordType === 'task');
  const version = (entry: AuditEntry) => (entry.after as Row).version;
  const made = tasks.find((entry) => entry.before === null);
  return {
    task: made ? { id: made.recordId, version: version(made) } : null,
    due: made ? ((made.after as { due_on: string | null }).due_on ?? null) : null,
    completed: tasks
      .filter((entry) => entry.before !== null)
      .map((entry) => ({ id: entry.recordId, version: version(entry) })),
  };
}

function personReceipt(
  db: DatabaseSync,
  added: ReturnType<typeof addNewPerson>,
  dealId: string | null,
) {
  const contact = requireRow<Row>(db, 'contacts', added.contactId, 'Contact');
  return {
    contactId: contact.id,
    version: contact.version,
    dealId,
    dealRole: added.dealRole ?? '',
  };
}

/** The follow-up is named after the Outlook meeting's subject, else the deal or company. */
function followUpSubject(db: DatabaseSync, target: Target): string {
  const subject = target.activity?.subject?.trim();
  return subject || nameOf(db, target);
}

const save = defineCommand({
  schema: saveSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now, registry }) => {
    const target = resolveTarget(db, actor, input);
    const steps: Steps = { db, actor, now, registry: registry!, entries: [] };
    const added = input.person ? addNewPerson(steps, target, input.person as NewPerson) : null;
    const notes = saveNotes(steps, target, input, added?.contactId ?? null);
    if (added && notes && !notes.created) {
      linkPerson(steps, notes.id, added.contactId);
    }
    const stage = input.moveStage ? moveStage(steps, target.dealId) : null;
    const logged = {
      ...input,
      kind: 'meeting',
      subject: followUpSubject(db, target),
      ...target,
      contactId: null,
      loanId: null,
    };
    steps.entries.push(...followUpEntries({ db, actor, now, registry }, logged));
    const receipt: Receipt = {
      activity: notes,
      ...taskReceipts(steps.entries),
      stage,
      person: added ? personReceipt(db, added, target.dealId) : null,
    };
    const id = randomUUID();
    db.prepare(
      'INSERT INTO after_meeting_saves (id, actor_id, receipt_json, created_at) VALUES (?, ?, ?, ?)',
    ).run(id, actor.id, JSON.stringify(receipt), now);
    return {
      recordType: 'after_meeting_save',
      recordId: id,
      before: null,
      after: { id, ...receipt },
      result: {
        id,
        version: 1,
        due: receipt.due,
        dealId: target.dealId,
        companyId: target.companyId,
      },
      related: steps.entries,
    };
  },
});

export const afterMeetingCommands: CommandRegistry = { 'meeting.afterSave': save };

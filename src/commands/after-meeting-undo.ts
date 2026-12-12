import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import type { Receipt } from './after-meeting.ts';
import { nestedStep } from './deal-person.ts';
import type { Steps } from './deal-person.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { WRITERS, idField, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

type SaveRow = { id: string; actor_id: string; receipt_json: string; undone_at: string | null };

const CHANGED = 'Something changed after this was saved, so it cannot be undone here.';

function loadSave(db: DatabaseSync, actorId: string, id: string): SaveRow {
  const row = db.prepare('SELECT * FROM after_meeting_saves WHERE id = ?').get(id) as
    SaveRow | undefined;
  if (!row || row.actor_id !== actorId) {
    throw new AppError(404, 'Nothing to undo');
  }
  if (row.undone_at) {
    throw new AppError(409, 'This save was already undone');
  }
  return row;
}

function undoPerson(steps: Steps, person: NonNullable<Receipt['person']>): void {
  if (person.dealId) {
    const { dealId, contactId, dealRole: role } = person;
    nestedStep(steps, 'dealContact.remove', { dealId, contactId, role });
  }
  nestedStep(steps, 'contact.archive', { id: person.contactId }, person.version);
}

/** A meeting the save created is deleted with its links; an Outlook meeting gets its old text back. */
function undoActivity(steps: Steps, saved: NonNullable<Receipt['activity']>): void {
  const { db, now } = steps;
  const before = requireRow<Row>(db, 'activities', saved.id, 'Meeting');
  if (before.version !== saved.version) {
    throw new AppError(409, CHANGED);
  }
  if (!saved.created) {
    updateRow(db, 'activities', saved.id, now, { body: saved.priorBody });
    const after = requireRow<Row>(db, 'activities', saved.id, 'Meeting');
    steps.entries.push({ recordType: 'activity', recordId: saved.id, before, after });
    return;
  }
  const links = db
    .prepare(`SELECT ${SIGHT_CHECKED} * FROM activity_links WHERE activity_id = ?`)
    .all(saved.id) as Row[];
  db.prepare(`DELETE ${SIGHT_CHECKED} FROM activity_links WHERE activity_id = ?`).run(saved.id);
  db.prepare(`DELETE ${SIGHT_CHECKED} FROM activities WHERE id = ?`).run(saved.id);
  const gone = links.map((link) => ({
    recordType: 'activity_link',
    recordId: link.id,
    before: link,
    after: null,
  }));
  steps.entries.push({ recordType: 'activity', recordId: saved.id, before, after: null }, ...gone);
}

function undoReceipt(steps: Steps, receipt: Receipt): void {
  if (receipt.person) {
    undoPerson(steps, receipt.person);
  }
  if (receipt.stage) {
    const { dealId, fromStageId, version } = receipt.stage;
    nestedStep(steps, 'deal.move', { id: dealId, stageId: fromStageId }, version);
  }
  for (const task of receipt.completed) {
    nestedStep(steps, 'task.reopen', { id: task.id }, task.version);
  }
  if (receipt.task) {
    nestedStep(steps, 'task.cancel', { id: receipt.task.id }, receipt.task.version);
  }
  if (receipt.activity) {
    undoActivity(steps, receipt.activity);
  }
}

const undo = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  handler: ({ db, actor, input, now, registry }) => {
    const saved = loadSave(db, actor.id, input.id);
    const steps: Steps = { db, actor, now, registry: registry!, entries: [] };
    try {
      undoReceipt(steps, JSON.parse(saved.receipt_json) as Receipt);
    } catch (error) {
      if (error instanceof AppError && error.status === 409) {
        throw new AppError(409, CHANGED);
      }
      throw error;
    }
    db.prepare('UPDATE after_meeting_saves SET undone_at = ? WHERE id = ?').run(now, saved.id);
    return {
      recordType: 'after_meeting_save',
      recordId: saved.id,
      before: { id: saved.id, undone_at: null },
      after: { id: saved.id, undone_at: now },
      result: { id: saved.id, version: 1 },
      related: steps.entries,
    };
  },
});

export const afterMeetingUndoCommands: CommandRegistry = { 'meeting.afterUndo': undo };

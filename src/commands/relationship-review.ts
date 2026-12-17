import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { REVIEW_SUBJECT } from '../domain/relationship-review.ts';
import { AppError } from '../errors.ts';
import { insertActivity, linkAudit } from './activity-store.ts';
import { nestedStep } from './deal-person.ts';
import type { Steps } from './deal-person.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  idField,
  isoDate,
  optionalDate,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

/** Everything Undo needs to put back what one review save created or changed. */
export type ReviewReceipt = {
  companyId: string;
  activity: { id: string; version: number };
  company: { version: number; priorNextReviewOn: string | null };
  tasks: { id: string; version: number }[];
  nextReviewOn: string;
};

const followUpTask = z.strictObject({
  title: z.string().trim().min(1).max(200),
  dueOn: optionalDate,
});

const saveSchema = z.strictObject({
  companyId: idField,
  notes: optionalText(20000),
  nextReviewOn: isoDate,
  tasks: z
    .array(followUpTask)
    .max(3)
    .nullish()
    .transform((value) => value ?? []),
});

type CompanyRow = Row & {
  legal_name: string;
  archived_at: string | null;
  next_review_on: string | null;
};

const CHANGED = 'Something changed after this review was saved, so it cannot be undone here.';

function logReview(steps: Steps, company: CompanyRow, notes: string | null) {
  const { db, actor, now } = steps;
  const id = insertActivity(db, actor, now, {
    kind: 'note',
    subject: `${REVIEW_SUBJECT}: ${company.legal_name}`.slice(0, 200),
    body: notes ?? 'Reviewed; no notes added.',
    linkSource: 'manual',
    targets: { companyId: company.id },
  });
  const after = requireRow<Row>(db, 'activities', id, 'Activity');
  steps.entries.push(
    { recordType: 'activity', recordId: id, before: null, after },
    ...linkAudit(db, id),
  );
  return { id, version: after.version };
}

function moveDate(steps: Steps, company: CompanyRow, nextOn: string) {
  const { db, now } = steps;
  updateRow(db, 'companies', company.id, now, { next_review_on: nextOn });
  const after = requireRow<Row>(db, 'companies', company.id, 'Company');
  steps.entries.push({ recordType: 'company', recordId: company.id, before: company, after });
  return { version: after.version, priorNextReviewOn: company.next_review_on };
}

const save = defineCommand({
  schema: saveSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now, registry }) => {
    const company = requireRow<CompanyRow>(db, 'companies', input.companyId, 'Company');
    if (company.archived_at !== null) {
      throw new AppError(409, 'This company is archived.');
    }
    const steps: Steps = { db, actor, now, registry: registry!, entries: [] };
    const activity = logReview(steps, company, input.notes);
    const moved = moveDate(steps, company, input.nextReviewOn);
    const tasks = input.tasks.map((task) =>
      nestedStep(steps, 'task.create', {
        title: task.title,
        type: 'annual_review',
        dueOn: task.dueOn,
        ownerId: actor.id,
        companyId: company.id,
      }),
    );
    const receipt: ReviewReceipt = {
      companyId: company.id,
      activity,
      company: moved,
      tasks: tasks.map((task) => ({ id: task.id, version: task.version })),
      nextReviewOn: input.nextReviewOn,
    };
    const id = randomUUID();
    db.prepare(
      `INSERT INTO relationship_review_saves (id, actor_id, receipt_json, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(id, actor.id, JSON.stringify(receipt), now);
    return {
      recordType: 'relationship_review',
      recordId: id,
      before: null,
      after: { id, ...receipt },
      result: { id, version: 1, companyId: company.id, nextReviewOn: input.nextReviewOn },
      related: steps.entries,
    };
  },
});

type SaveRow = { id: string; actor_id: string; receipt_json: string; undone_at: string | null };

function loadSave(db: DatabaseSync, actorId: string, id: string): SaveRow {
  const row = db.prepare('SELECT * FROM relationship_review_saves WHERE id = ?').get(id) as
    SaveRow | undefined;
  if (!row || row.actor_id !== actorId) {
    throw new AppError(404, 'Nothing to undo');
  }
  if (row.undone_at) {
    throw new AppError(409, 'This review was already undone');
  }
  return row;
}

/** The review note is deleted with its links, as After the meeting deletes a meeting it created. */
function removeActivity(steps: Steps, saved: ReviewReceipt['activity']): void {
  const { db } = steps;
  const before = requireRow<Row>(db, 'activities', saved.id, 'Activity');
  if (before.version !== saved.version) {
    throw new AppError(409, CHANGED);
  }
  const links = db
    .prepare(`SELECT ${SIGHT_CHECKED} * FROM activity_links WHERE activity_id = ?`)
    .all(saved.id) as Row[];
  db.prepare(`DELETE ${SIGHT_CHECKED} FROM activity_links WHERE activity_id = ?`).run(saved.id);
  db.prepare(`DELETE ${SIGHT_CHECKED} FROM activities WHERE id = ?`).run(saved.id);
  steps.entries.push(
    { recordType: 'activity', recordId: saved.id, before, after: null },
    ...links.map((link) => ({
      recordType: 'activity_link',
      recordId: link.id,
      before: link,
      after: null,
    })),
  );
}

function restoreDate(steps: Steps, receipt: ReviewReceipt): void {
  const { db, now } = steps;
  const before = requireRow<Row>(db, 'companies', receipt.companyId, 'Company');
  if (before.version !== receipt.company.version) {
    throw new AppError(409, CHANGED);
  }
  updateRow(db, 'companies', receipt.companyId, now, {
    next_review_on: receipt.company.priorNextReviewOn,
  });
  const after = requireRow<Row>(db, 'companies', receipt.companyId, 'Company');
  steps.entries.push({ recordType: 'company', recordId: receipt.companyId, before, after });
}

function undoReceipt(steps: Steps, receipt: ReviewReceipt): void {
  for (const task of receipt.tasks) {
    nestedStep(steps, 'task.cancel', { id: task.id }, task.version);
  }
  restoreDate(steps, receipt);
  removeActivity(steps, receipt.activity);
}

const undo = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  handler: ({ db, actor, input, now, registry }) => {
    const saved = loadSave(db, actor.id, input.id);
    const steps: Steps = { db, actor, now, registry: registry!, entries: [] };
    const receipt = JSON.parse(saved.receipt_json) as ReviewReceipt;
    try {
      undoReceipt(steps, receipt);
    } catch (error) {
      if (error instanceof AppError && error.status === 409) {
        throw new AppError(409, CHANGED);
      }
      throw error;
    }
    db.prepare('UPDATE relationship_review_saves SET undone_at = ? WHERE id = ?').run(
      now,
      saved.id,
    );
    return {
      recordType: 'relationship_review',
      recordId: saved.id,
      before: { id: saved.id, undone_at: null },
      after: { id: saved.id, undone_at: now },
      result: { id: saved.id, version: 1, companyId: receipt.companyId },
      related: steps.entries,
    };
  },
});

/** Sets or clears the next relationship review without logging a review. */
const setNext = defineCommand({
  schema: z.strictObject({ id: idField, nextReviewOn: optionalDate }),
  roles: WRITERS,
  currentVersion: versionOf('companies'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'companies', input.id, 'Company');
    updateRow(db, 'companies', input.id, now, { next_review_on: input.nextReviewOn });
    return reload(db, 'companies', 'company', input.id, before);
  },
});

export const relationshipReviewCommands: CommandRegistry = {
  'company.setNextReview': setNext,
  'company.reviewSave': save,
  'company.reviewUndo': undo,
};

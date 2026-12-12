import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { COMPANY_ROLES, PROSPECT_STATUSES, vocabField } from '../domain/vocab.ts';
import { nullable } from './directory-shared.ts';
import { emailInput, phoneInput } from './directory-links.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerContext } from './gateway.ts';
import { syncFollowUpTask } from './prospect-follow-up.ts';
import type { EntryRow } from './prospect-follow-up.ts';
import { requireChangeableList } from './prospect-lists.ts';
import {
  WRITERS,
  idField,
  insertRow,
  optionalDate,
  optionalText,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';

const idList = z
  .array(idField)
  .max(500)
  .nullish()
  .transform((value) => [...new Set(value ?? [])]);

function requireEntry(db: DatabaseSync, id: string): EntryRow {
  return requireRow<EntryRow>(db, 'prospect_entries', id, 'Prospect entry');
}

/** The entry and its list, after checking the actor may change that list. */
function changeable(context: HandlerContext<{ id: string }>) {
  const entry = requireEntry(context.db, context.input.id);
  const list = requireChangeableList(context.db, context.actor, context.sight, entry.list_id);
  return { entry, list };
}

function requireActive(db: DatabaseSync, table: string, id: string, label: string): void {
  if (table === 'referral_sources') {
    const source = requireRow<{ active: number }>(db, table, id, label);
    if (!source.active) {
      throw new AppError(409, 'That referral source is inactive');
    }
    return;
  }
  const row = requireRow<{ archived_at: string | null }>(db, table, id, label);
  if (row.archived_at) {
    throw new AppError(409, `That ${label.toLowerCase()} is archived`);
  }
}

function isOnList(db: DatabaseSync, listId: string, column: string, id: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT ${SIGHT_CHECKED} 1 FROM prospect_entries WHERE list_id = ? AND ${column} = ?`,
      )
      .get(listId, id),
  );
}

type Column = 'contact_id' | 'company_id' | 'referral_source_id';
type Target = { column: Column; id: string };

const TARGET_TABLES: Record<Column, [string, string]> = {
  contact_id: ['contacts', 'Contact'],
  company_id: ['companies', 'Company'],
  referral_source_id: ['referral_sources', 'Referral source'],
};

const add = defineCommand({
  schema: z.strictObject({
    listId: idField,
    contactIds: idList,
    companyIds: idList,
    referralSourceIds: idList,
  }),
  roles: WRITERS,
  handler: ({ db, actor, sight, input, now }) => {
    const list = requireChangeableList(db, actor, sight, input.listId);
    const wanted: Target[] = [
      ...input.contactIds.map((id) => ({ column: 'contact_id' as const, id })),
      ...input.companyIds.map((id) => ({ column: 'company_id' as const, id })),
      ...input.referralSourceIds.map((id) => ({ column: 'referral_source_id' as const, id })),
    ];
    if (wanted.length === 0) {
      throw new AppError(400, 'Choose at least one contact, company or referral source');
    }
    for (const target of wanted) {
      const [table, label] = TARGET_TABLES[target.column];
      requireActive(db, table, target.id, label);
    }
    const fresh = wanted.filter((target) => !isOnList(db, list.id, target.column, target.id));
    if (fresh.length === 0) {
      throw new AppError(409, 'Already on this list');
    }
    const ids = fresh.map((target) =>
      insertRow(db, 'prospect_entries', now, {
        list_id: list.id,
        [target.column]: target.id,
        added_by: actor.id,
      }),
    );
    const entries = ids.map((id) => requireEntry(db, id));
    const [first, ...rest] = entries as [EntryRow, ...EntryRow[]];
    const related: AuditEntry[] = rest.map((entry) => ({
      recordType: 'prospect_entry',
      recordId: entry.id,
      before: null,
      after: entry,
    }));
    const skipped = wanted.length - fresh.length;
    const done = outcome('prospect_entry', first.id, null, first);
    return {
      ...done,
      related,
      result: { id: first.id, version: 1, ids, added: ids.length, skipped },
    };
  },
});

const setStatus = defineCommand({
  schema: z.strictObject({ id: idField, status: vocabField(PROSPECT_STATUSES) }),
  roles: WRITERS,
  currentVersion: versionOf('prospect_entries'),
  handler: (context) => {
    const { entry } = changeable(context);
    updateRow(context.db, 'prospect_entries', entry.id, context.now, {
      status: context.input.status,
    });
    return reload(context.db, 'prospect_entries', 'prospect_entry', entry.id, entry);
  },
});

const setFollowUp = defineCommand({
  schema: z.strictObject({ id: idField, date: optionalDate }),
  roles: WRITERS,
  currentVersion: versionOf('prospect_entries'),
  handler: (context) => {
    const { db, input, now } = context;
    const { entry, list } = changeable(context);
    const synced = syncFollowUpTask(context, list, entry, input.date);
    updateRow(db, 'prospect_entries', entry.id, now, {
      next_follow_up: input.date,
      follow_up_task_id: synced.taskId,
    });
    const done = reload(db, 'prospect_entries', 'prospect_entry', entry.id, entry);
    return { ...done, related: synced.entries };
  },
});

const note = defineCommand({
  schema: z.strictObject({ id: idField, note: optionalText(2000) }),
  roles: WRITERS,
  currentVersion: versionOf('prospect_entries'),
  handler: (context) => {
    const { entry } = changeable(context);
    updateRow(context.db, 'prospect_entries', entry.id, context.now, { note: context.input.note });
    return reload(context.db, 'prospect_entries', 'prospect_entry', entry.id, entry);
  },
});

const remove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('prospect_entries'),
  handler: (context) => {
    const { db } = context;
    const { entry, list } = changeable(context);
    const synced = syncFollowUpTask(context, list, entry, null);
    // The entry was read through `requireEntry`, so its list is visible.
    db.prepare(`DELETE ${SIGHT_CHECKED} FROM prospect_entries WHERE id = ?`).run(entry.id);
    const done = outcome('prospect_entry', entry.id, entry, null);
    return { ...done, related: synced.entries };
  },
});

/** Makes the contact at the company of a company-only entry, and moves the entry onto that contact. */
const addContact = defineCommand({
  schema: z.strictObject({
    id: idField,
    firstName: optionalText(80),
    lastName: optionalText(80),
    title: optionalText(120),
    email: emailInput,
    phone: phoneInput,
    role: nullable(vocabField(COMPANY_ROLES)),
    confirmDuplicate: z.boolean().default(false),
  }),
  roles: WRITERS,
  currentVersion: versionOf('prospect_entries'),
  handler: (context) => {
    const { db, actor, input, now, registry } = context;
    const { entry } = changeable(context);
    if (!entry.company_id || !registry) {
      throw new AppError(409, 'This entry already has a contact');
    }
    requireActive(db, 'companies', entry.company_id, 'Company');
    const companyId = entry.company_id;
    const fields = Object.fromEntries(Object.entries(input).filter(([name]) => name !== 'id'));
    const made = runNested(
      db,
      actor,
      'contact.create',
      registry,
      { ...fields, companyId },
      undefined,
      now,
    );
    updateRow(db, 'prospect_entries', entry.id, now, {
      contact_id: made.recordId,
      company_id: null,
    });
    const done = reload(db, 'prospect_entries', 'prospect_entry', entry.id, entry);
    const { recordType, recordId, before, after } = made;
    return { ...done, related: [{ recordType, recordId, before, after }, ...(made.related ?? [])] };
  },
});

export const prospectEntryCommands: CommandRegistry = {
  'prospectEntry.add': add,
  'prospectEntry.setStatus': setStatus,
  'prospectEntry.setFollowUp': setFollowUp,
  'prospectEntry.note': note,
  'prospectEntry.remove': remove,
  'prospectEntry.addContact': addContact,
};

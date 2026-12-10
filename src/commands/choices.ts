import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { clearChoiceCache } from '../domain/choices.ts';
import { CHOICE_LISTS } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ADMIN_ONLY,
  idField,
  insertRow,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

type ChoiceRecord = Row & {
  list: string;
  value: string;
  label: string;
  position: number;
  locked: number;
  archived_at: string | null;
};

const CUSTOM_LIST = /^custom:(contact|company|deal|loan):[a-z0-9_]+$/;
const builtInLists = CHOICE_LISTS.map((entry) => entry.name);
const listField = z
  .string()
  .refine((name) => builtInLists.includes(name) || CUSTOM_LIST.test(name), 'is not a known list');
const labelField = z.string().trim().min(1).max(60);
const MAX_VALUE_LENGTH = 40;

/** "Broker license" becomes "broker_license": a value's stable key, made once from its label. */
export function slugOf(label: string): string {
  return label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_|_$/g, '')
    .slice(0, MAX_VALUE_LENGTH);
}

function activeRows(db: DatabaseSync, list: string): ChoiceRecord[] {
  return db
    .prepare(
      'SELECT * FROM choice_values WHERE list = ? AND archived_at IS NULL ORDER BY position, value',
    )
    .all(list) as ChoiceRecord[];
}

function requireChoice(db: DatabaseSync, id: string): ChoiceRecord {
  return requireRow<ChoiceRecord>(db, 'choice_values', id, 'Choice');
}

/** A custom field's list is known once the field exists. */
function requireKnownList(db: DatabaseSync, list: string): void {
  if (builtInLists.includes(list)) {
    return;
  }
  if (!db.prepare('SELECT 1 FROM custom_fields WHERE choice_list = ?').get(list)) {
    throw new AppError(404, 'That list does not exist');
  }
}

function finish(db: DatabaseSync, id: string, before: ChoiceRecord | null) {
  clearChoiceCache(db);
  return reload(db, 'choice_values', 'choice_value', id, before);
}

const addChoice = defineCommand({
  schema: z.strictObject({ list: listField, label: labelField }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    requireKnownList(db, input.list);
    const value = slugOf(input.label);
    if (!value) {
      throw new AppError(400, 'Give the choice a label with letters or numbers');
    }
    const taken = db
      .prepare('SELECT archived_at FROM choice_values WHERE list = ? AND value = ?')
      .get(input.list, value) as { archived_at: string | null } | undefined;
    if (taken) {
      const hint = taken.archived_at ? ' It is archived; restore it instead.' : '';
      throw new AppError(409, `This list already has a choice named like that.${hint}`);
    }
    const last = db
      .prepare('SELECT max(position) AS position FROM choice_values WHERE list = ?')
      .get(input.list) as { position: number | null };
    const id = insertRow(db, 'choice_values', now, {
      list: input.list,
      value,
      label: input.label,
      position: (last.position ?? -1) + 1,
      locked: 0,
    });
    return finish(db, id, null);
  },
});

const relabelChoice = defineCommand({
  schema: z.strictObject({ id: idField, label: labelField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('choice_values'),
  handler: ({ db, input, now }) => {
    const before = requireChoice(db, input.id);
    updateRow(db, 'choice_values', input.id, now, { label: input.label });
    return finish(db, input.id, before);
  },
});

const moveChoice = defineCommand({
  schema: z.strictObject({ id: idField, direction: z.enum(['up', 'down']) }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('choice_values'),
  handler: ({ db, input, now }) => {
    const before = requireChoice(db, input.id);
    const active = activeRows(db, before.list);
    const index = active.findIndex((row) => row.id === input.id);
    const other = active[input.direction === 'up' ? index - 1 : index + 1];
    if (index < 0 || !other) {
      throw new AppError(409, 'The choice cannot move that way');
    }
    updateRow(db, 'choice_values', other.id, now, { position: before.position });
    updateRow(db, 'choice_values', input.id, now, { position: other.position });
    return finish(db, input.id, before);
  },
});

const archiveChoice = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('choice_values'),
  handler: ({ db, input, now }) => {
    const before = requireChoice(db, input.id);
    if (before.locked) {
      throw new AppError(
        409,
        `"${before.label}" is used by the system and cannot be archived; it can be renamed or moved`,
      );
    }
    if (before.archived_at) {
      throw new AppError(409, 'This choice is already archived');
    }
    updateRow(db, 'choice_values', input.id, now, { archived_at: now });
    return finish(db, input.id, before);
  },
});

const restoreChoice = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('choice_values'),
  handler: ({ db, input, now }) => {
    const before = requireChoice(db, input.id);
    if (!before.archived_at) {
      throw new AppError(409, 'This choice is not archived');
    }
    const last = db
      .prepare('SELECT max(position) AS position FROM choice_values WHERE list = ?')
      .get(before.list) as { position: number };
    updateRow(db, 'choice_values', input.id, now, {
      archived_at: null,
      position: last.position + 1,
    });
    return finish(db, input.id, before);
  },
});

export const choiceCommands: CommandRegistry = {
  'choice.add': addChoice,
  'choice.relabel': relabelChoice,
  'choice.move': moveChoice,
  'choice.archive': archiveChoice,
  'choice.restore': restoreChoice,
};

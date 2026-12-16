import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  CUSTOM_KINDS,
  CUSTOM_OBJECTS,
  LISTED_KINDS,
  customFields,
} from '../domain/custom-fields.ts';
import type { CustomField } from '../domain/custom-fields.ts';
import { AppError } from '../errors.ts';
import { PRODUCTS, vocabField } from '../domain/vocab.ts';
import { clearChoiceCache } from '../domain/choices.ts';
import { deleteBlocker } from '../domain/custom-field-delete.ts';
import { requiringStage } from '../domain/stage-rules.ts';
import { slugOf } from './choices.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ADMIN_ONLY,
  idField,
  insertRow,
  optionalText,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';

const labelField = z.string().trim().min(1).max(60);
const productsField = z.array(vocabField(PRODUCTS)).max(50).optional();
const pipelinesField = z.array(idField).max(20).optional();
/** A record-page section; empty means none. Left out on a rename, the section stays. */
const sectionField = z
  .string()
  .trim()
  .max(40)
  .nullish()
  .transform((value) => (value === undefined ? undefined : value || null));
const kindField = z.enum(CUSTOM_KINDS.map(([kind]) => kind) as [string, ...string[]]);

function requireField(db: DatabaseSync, id: string): CustomField {
  return requireRow<CustomField>(db, 'custom_fields', id, 'Custom field');
}

function finish(db: DatabaseSync, id: string, before: CustomField | null) {
  return reload(db, 'custom_fields', 'custom_field', id, before);
}

/** Products a field is limited to, stored as comma-separated keys; none means every product. */
function productsValue(object: string, products: string[] | undefined): string | null | undefined {
  if (products === undefined) {
    return undefined;
  }
  if (products.length > 0 && object !== 'deal') {
    throw new AppError(400, 'Only deal fields can be limited to some products');
  }
  return products.length > 0 ? [...new Set(products)].join(',') : null;
}

/** Pipelines a deal field is limited to, stored as comma-separated ids; none means every pipeline. */
function pipelinesValue(
  db: DatabaseSync,
  object: string,
  pipelines: string[] | undefined,
): string | null | undefined {
  if (pipelines === undefined) {
    return undefined;
  }
  if (pipelines.length > 0 && object !== 'deal') {
    throw new AppError(400, 'Only deal fields can be limited to some pipelines');
  }
  for (const id of pipelines) {
    if (!db.prepare('SELECT 1 FROM pipelines WHERE id = ?').get(id)) {
      throw new AppError(400, 'Choose pipelines from the list');
    }
  }
  return pipelines.length > 0 ? [...new Set(pipelines)].join(',') : null;
}

function nextPosition(db: DatabaseSync, object: string): number {
  const last = db
    .prepare('SELECT max(position) AS position FROM custom_fields WHERE object = ?')
    .get(object) as { position: number | null };
  return (last.position ?? -1) + 1;
}

/** The new field's key, a slug of its label; refused when empty or already taken. */
function freeKey(db: DatabaseSync, object: string, label: string): string {
  const key = slugOf(label);
  if (!key) {
    throw new AppError(400, 'Give the field a label with letters or numbers');
  }
  const taken = db
    .prepare('SELECT archived_at FROM custom_fields WHERE object = ? AND key = ?')
    .get(object, key) as { archived_at: string | null } | undefined;
  if (taken) {
    const hint = taken.archived_at ? ' It is archived; restore it instead.' : '';
    throw new AppError(409, `${object} already has a field named like that.${hint}`);
  }
  return key;
}

const createField = defineCommand({
  schema: z.strictObject({
    object: z.enum(CUSTOM_OBJECTS),
    label: labelField,
    kind: kindField,
    helpText: optionalText(300),
    required: z.boolean().default(false),
    filterable: z.boolean().default(false),
    showInList: z.boolean().default(false),
    products: productsField,
    pipelines: pipelinesField,
    section: sectionField,
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    const key = freeKey(db, input.object, input.label);
    const id = insertRow(db, 'custom_fields', now, {
      object: input.object,
      key,
      label: input.label,
      kind: input.kind,
      choice_list: LISTED_KINDS.includes(input.kind) ? `custom:${input.object}:${key}` : null,
      required: input.required ? 1 : 0,
      filterable: input.filterable ? 1 : 0,
      show_in_list: input.showInList ? 1 : 0,
      position: nextPosition(db, input.object),
      help_text: input.helpText,
      products: productsValue(input.object, input.products) ?? null,
      pipelines: pipelinesValue(db, input.object, input.pipelines) ?? null,
      section: input.section ?? null,
    });
    return finish(db, id, null);
  },
});

function flagOf(given: boolean | undefined, held: number): number {
  return given === undefined ? held : given ? 1 : 0;
}

/** Changes what people read: the label, the help text and the required, filterable and show-in-list flags. */
const relabelField = defineCommand({
  schema: z.strictObject({
    id: idField,
    label: labelField,
    helpText: optionalText(300),
    required: z.boolean().optional(),
    filterable: z.boolean().optional(),
    showInList: z.boolean().optional(),
    products: productsField,
    pipelines: pipelinesField,
    section: sectionField,
  }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('custom_fields'),
  handler: ({ db, input, now }) => {
    const before = requireField(db, input.id);
    const products = productsValue(before.object, input.products);
    const pipelines = pipelinesValue(db, before.object, input.pipelines);
    updateRow(db, 'custom_fields', input.id, now, {
      ...(products === undefined ? {} : { products }),
      ...(pipelines === undefined ? {} : { pipelines }),
      ...(input.section === undefined ? {} : { section: input.section }),
      label: input.label,
      help_text: input.helpText,
      required: flagOf(input.required, before.required),
      filterable: flagOf(input.filterable, before.filterable),
      show_in_list: flagOf(input.showInList, before.show_in_list),
    });
    return finish(db, input.id, before);
  },
});

/** A field a stage requires cannot be archived; the message names the stage. */
function refuseIfStageRequires(db: DatabaseSync, field: CustomField): void {
  const stage = requiringStage(db, `custom:${field.id}`);
  if (stage) {
    throw new AppError(
      409,
      `${field.label} is required to enter ${stage}. Remove it from that stage's rules first.`,
    );
  }
}

const moveField = defineCommand({
  schema: z.strictObject({ id: idField, direction: z.enum(['up', 'down']) }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('custom_fields'),
  handler: ({ db, input, now }) => {
    const before = requireField(db, input.id);
    // Up and Down move a field within its section.
    const active = customFields(db, before.object).filter((row) => row.section === before.section);
    const index = active.findIndex((row) => row.id === input.id);
    const other = active[input.direction === 'up' ? index - 1 : index + 1];
    if (index < 0 || !other) {
      throw new AppError(409, 'The field cannot move that way');
    }
    updateRow(db, 'custom_fields', other.id, now, { position: before.position });
    updateRow(db, 'custom_fields', input.id, now, { position: other.position });
    return finish(db, input.id, before);
  },
});

const archiveField = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('custom_fields'),
  handler: ({ db, input, now }) => {
    const before = requireField(db, input.id);
    if (before.archived_at) {
      throw new AppError(409, 'This field is already archived');
    }
    refuseIfStageRequires(db, before);
    updateRow(db, 'custom_fields', input.id, now, { archived_at: now });
    return finish(db, input.id, before);
  },
});

const restoreField = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('custom_fields'),
  handler: ({ db, input, now }) => {
    const before = requireField(db, input.id);
    if (!before.archived_at) {
      throw new AppError(409, 'This field is not archived');
    }
    updateRow(db, 'custom_fields', input.id, now, {
      archived_at: null,
      position: nextPosition(db, before.object),
    });
    return finish(db, input.id, before);
  },
});

/**
 * Deletes a field nothing uses. The audit entry keeps the whole definition, with its choices, so
 * the field can be recreated.
 */
const deleteField = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('custom_fields'),
  handler: ({ db, input }) => {
    const before = requireField(db, input.id);
    const blocker = deleteBlocker(db, before);
    if (blocker) {
      throw new AppError(409, `${before.label} cannot be deleted. ${blocker} Archive it instead.`);
    }
    const choices = db
      .prepare('SELECT label FROM choice_values WHERE list = ? ORDER BY position')
      .all(before.choice_list ?? '') as { label: string }[];
    db.prepare('DELETE FROM choice_values WHERE list = ?').run(before.choice_list ?? '');
    clearChoiceCache(db);
    db.prepare('DELETE FROM custom_fields WHERE id = ?').run(input.id);
    const definition = { ...before, choices: choices.map((choice) => choice.label).join(', ') };
    return outcome('custom_field', input.id, definition, null);
  },
});

export const customFieldCommands: CommandRegistry = {
  'customField.create': createField,
  'customField.relabel': relabelField,
  'customField.move': moveField,
  'customField.archive': archiveField,
  'customField.restore': restoreField,
  'customField.delete': deleteField,
};

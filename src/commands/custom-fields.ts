import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { CUSTOM_KINDS, CUSTOM_OBJECTS, customFields } from '../domain/custom-fields.ts';
import type { CustomField } from '../domain/custom-fields.ts';
import { AppError } from '../errors.ts';
import { PRODUCTS, vocabField } from '../domain/vocab.ts';
import { slugOf } from './choices.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ADMIN_ONLY,
  idField,
  insertRow,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';

const labelField = z.string().trim().min(1).max(60);
const productsField = z.array(vocabField(PRODUCTS)).max(50).optional();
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

function nextPosition(db: DatabaseSync, object: string): number {
  const last = db
    .prepare('SELECT max(position) AS position FROM custom_fields WHERE object = ?')
    .get(object) as { position: number | null };
  return (last.position ?? -1) + 1;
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
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    const key = slugOf(input.label);
    if (!key) {
      throw new AppError(400, 'Give the field a label with letters or numbers');
    }
    const taken = db
      .prepare('SELECT archived_at FROM custom_fields WHERE object = ? AND key = ?')
      .get(input.object, key) as { archived_at: string | null } | undefined;
    if (taken) {
      const hint = taken.archived_at ? ' It is archived; restore it instead.' : '';
      throw new AppError(409, `${input.object} already has a field named like that.${hint}`);
    }
    const id = insertRow(db, 'custom_fields', now, {
      object: input.object,
      key,
      label: input.label,
      kind: input.kind,
      choice_list: input.kind === 'choice' ? `custom:${input.object}:${key}` : null,
      required: input.required ? 1 : 0,
      filterable: input.filterable ? 1 : 0,
      show_in_list: input.showInList ? 1 : 0,
      position: nextPosition(db, input.object),
      help_text: input.helpText,
      products: productsValue(input.object, input.products) ?? null,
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
  }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('custom_fields'),
  handler: ({ db, input, now }) => {
    const before = requireField(db, input.id);
    const products = productsValue(before.object, input.products);
    updateRow(db, 'custom_fields', input.id, now, {
      ...(products === undefined ? {} : { products }),
      label: input.label,
      help_text: input.helpText,
      required: flagOf(input.required, before.required),
      filterable: flagOf(input.filterable, before.filterable),
      show_in_list: flagOf(input.showInList, before.show_in_list),
    });
    return finish(db, input.id, before);
  },
});

const moveField = defineCommand({
  schema: z.strictObject({ id: idField, direction: z.enum(['up', 'down']) }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('custom_fields'),
  handler: ({ db, input, now }) => {
    const before = requireField(db, input.id);
    const active = customFields(db, before.object);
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

export const customFieldCommands: CommandRegistry = {
  'customField.create': createField,
  'customField.relabel': relabelField,
  'customField.move': moveField,
  'customField.archive': archiveField,
  'customField.restore': restoreField,
};

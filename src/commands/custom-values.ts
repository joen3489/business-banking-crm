import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED, ambientSight, visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import { z } from 'zod';
import { activeChoices, isArchivedChoice } from '../domain/choices.ts';
import {
  OBJECT_TABLES,
  appliesToDeal,
  CUSTOM_OBJECTS,
  auditKey,
  customFields,
  customFieldById,
  fieldVocabulary,
} from '../domain/custom-fields.ts';
import type { CustomField, CustomObject, DealScope } from '../domain/custom-fields.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry, HandlerOutcome } from './gateway.ts';
import { parsePercent } from '../money.ts';
import { WRITERS, idField, isoDate, nonNegativeCents, requireRow } from './shared.ts';

type RawValue = string | number | boolean | null | undefined;
type Held = string | null;

const rawValue = z.union([z.string(), z.number(), z.boolean(), z.null()]).optional();
const YES_WORDS = new Map([
  ['1', '1'],
  ['yes', '1'],
  ['true', '1'],
  ['0', '0'],
  ['no', '0'],
  ['false', '0'],
]);

function textOf(raw: RawValue): string {
  return raw === null || raw === undefined ? '' : String(raw).trim();
}

function parsed<T>(schema: z.ZodType<T>, raw: unknown, label: string, hint: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new AppError(400, `${label} ${hint}`);
  }
  return result.data;
}

function numberText(text: string, label: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(text) || !Number.isFinite(Number(text))) {
    throw new AppError(400, `${label} must be a number such as 12 or 3.5`);
  }
  return String(Number(text));
}

function choiceText(field: CustomField, text: string, held: Held): string {
  const vocabulary = fieldVocabulary(field);
  const active = activeChoices(vocabulary);
  if (active.some(([key]) => key === text) || text === held) {
    return text;
  }
  const wording = isArchivedChoice(vocabulary, text)
    ? 'is archived and cannot be chosen now'
    : 'is not one of the choices';
  const options = active.map(([, name]) => name).join(', ');
  throw new AppError(400, `${field.label} ${wording}. Pick one of: ${options}`);
}

function userText(db: DatabaseSync, field: CustomField, text: string, held: Held): string {
  const row = db.prepare('SELECT status FROM users WHERE id = ?').get(text) as
    { status: string } | undefined;
  if (!row || (row.status !== 'active' && text !== held)) {
    throw new AppError(400, `${field.label} must be an active user`);
  }
  return text;
}

function choicesText(field: CustomField, text: string, held: Held): string {
  const keep = new Set((held ?? '').split(','));
  const picked = [...new Set(text.split(',').map((key) => key.trim()))].filter(Boolean);
  for (const key of picked) {
    choiceText(field, key, keep.has(key) ? key : null);
  }
  return picked.sort().join(',');
}

function percentText(text: string, label: string): string {
  const bps = parsePercent(text.replace(/%$/, '').trim());
  if (Number.isNaN(bps) || bps > 100_000) {
    throw new AppError(400, `${label} must be a percent such as 75 or 6.25`);
  }
  return String(bps);
}

function moneyText(text: string, label: string): string {
  const cents = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  return String(parsed(nonNegativeCents, cents, label, 'must be whole cents'));
}

type Reader = (db: DatabaseSync, field: CustomField, text: string, held: Held) => string;

/** How each kind reads its text; a kind not listed is a person. */
const READERS: Record<string, Reader> = {
  text: (_db, field, text) =>
    parsed(z.string().max(200), text, field.label, 'must be at most 200 characters'),
  long_text: (_db, field, text) =>
    parsed(z.string().max(2000), text, field.label, 'must be at most 2000 characters'),
  number: (_db, field, text) => numberText(text, field.label),
  money: (_db, field, text) => moneyText(text, field.label),
  percent: (_db, field, text) => percentText(text, field.label),
  date: (_db, field, text) => parsed(isoDate, text, field.label, 'must be a real date, YYYY-MM-DD'),
  yes_no: (_db, field, text) =>
    parsed(z.string(), YES_WORDS.get(text.toLowerCase()), field.label, 'must be yes or no'),
  choice: (_db, field, text, held) => choiceText(field, text, held),
  multi_choice: (_db, field, text, held) => choicesText(field, text, held),
};

/**
 * The canonical stored text for a raw value, or null when it clears the field. Throws a plain 400.
 * A percent is stored in basis points; several choices as their keys, sorted, comma separated.
 */
export function canonicalValue(
  db: DatabaseSync,
  field: CustomField,
  raw: RawValue,
  held: Held,
): string | null {
  const text = textOf(raw);
  if (text === '') {
    return null;
  }
  const reader = READERS[field.kind] ?? userText;
  return reader(db, field, text, held);
}

/** The running command's sight; code outside a command is system code and sees every unit. */
function currentSight() {
  return ambientSight() ?? SYSTEM_SIGHT;
}

function heldValue(db: DatabaseSync, fieldId: string, recordId: string) {
  const sight = currentSight();
  return db
    .prepare(
      `SELECT cv.value, cv.version FROM custom_values cv
       WHERE cv.field_id = ? AND cv.record_id = ? AND ${visibleSql(sight, 'custom_values', 'cv')}`,
    )
    .get(fieldId, recordId) as { value: string; version: number } | undefined;
}

function requireRecord(db: DatabaseSync, object: CustomObject, recordId: string): void {
  requireRow(db, OBJECT_TABLES[object], recordId, object);
}

function requireActiveField(db: DatabaseSync, id: string, object?: CustomObject): CustomField {
  const field = customFieldById(db, id);
  if (!field || (object && field.object !== object)) {
    throw new AppError(404, 'Custom field not found');
  }
  if (field.archived_at) {
    throw new AppError(409, `${field.label} is archived and cannot be changed`);
  }
  return field;
}

type Change = { key: string; before: Held; after: Held };

/** Writes one value (an empty one deletes the row) and reports what changed, or null when nothing did. */
function writeValue(
  db: DatabaseSync,
  field: CustomField,
  recordId: string,
  raw: RawValue,
  now: string,
): Change | null {
  const visible = visibleSql(currentSight(), 'custom_values', 'custom_values');
  const current = heldValue(db, field.id, recordId);
  const next = canonicalValue(db, field, raw, current?.value ?? null);
  if ((current?.value ?? null) === next) {
    return null;
  }
  if (next === null) {
    db.prepare(`DELETE FROM custom_values WHERE field_id = ? AND record_id = ? AND ${visible}`).run(
      field.id,
      recordId,
    );
  } else if (current) {
    db.prepare(
      `UPDATE custom_values SET value = ?, version = version + 1, updated_at = ?
       WHERE field_id = ? AND record_id = ? AND ${visible}`,
    ).run(next, now, field.id, recordId);
  } else {
    db.prepare(
      `INSERT INTO custom_values ${SIGHT_CHECKED} (object, record_id, field_id, value, updated_at, version)
       VALUES (?, ?, ?, ?, ?, 1)`,
    ).run(field.object, recordId, field.id, next, now);
  }
  return { key: auditKey(field.id), before: current?.value ?? null, after: next };
}

function outcomeOf(
  object: CustomObject,
  recordId: string,
  changes: Change[],
  result: unknown,
): HandlerOutcome {
  const image = (side: 'before' | 'after') =>
    Object.fromEntries(changes.map((change) => [change.key, change[side]]));
  return {
    recordType: object,
    recordId,
    before: image('before'),
    after: image('after'),
    result,
  };
}

const setValue = defineCommand({
  schema: z.strictObject({ fieldId: idField, recordId: idField, value: rawValue }),
  roles: WRITERS,
  currentVersion: (db, input) => heldValue(db, input.fieldId, input.recordId)?.version,
  createsWhenMissing: true,
  handler: ({ db, input, now }) => {
    const field = requireActiveField(db, input.fieldId);
    requireRecord(db, field.object, input.recordId);
    const change = writeValue(db, field, input.recordId, input.value, now);
    const version = heldValue(db, field.id, input.recordId)?.version ?? 0;
    return outcomeOf(field.object, input.recordId, change ? [change] : [], {
      id: input.recordId,
      version,
    });
  },
});

const entrySchema = z.strictObject({
  fieldId: idField,
  value: rawValue,
  /** The value's version when the form was drawn; 0 when it was empty. */
  version: z.number().int().min(0).optional(),
});

const setManyValues = defineCommand({
  schema: z.strictObject({
    object: z.enum(CUSTOM_OBJECTS),
    recordId: idField,
    values: z.array(entrySchema).min(1).max(100),
  }),
  roles: WRITERS,
  handler: ({ db, input, now }) => {
    requireRecord(db, input.object, input.recordId);
    const changes: Change[] = [];
    for (const entry of input.values) {
      const field = requireActiveField(db, entry.fieldId, input.object);
      const seen = heldValue(db, field.id, input.recordId)?.version ?? 0;
      if (entry.version !== undefined && entry.version !== seen) {
        throw new AppError(
          409,
          `${field.label} changed since you opened this page`,
          'stale_version',
        );
      }
      const change = writeValue(db, field, input.recordId, entry.value, now);
      if (change) {
        changes.push(change);
      }
    }
    return outcomeOf(input.object, input.recordId, changes, {
      id: input.recordId,
      version: changes.length,
    });
  },
});

/** The custom values a create form posts: one entry per active field of the record type. */
export const customOnCreate = z
  .array(z.strictObject({ fieldId: idField, value: rawValue }))
  .max(100)
  .optional();

type CreateEntry = { fieldId: string; value?: RawValue };

function requireFilled(
  db: DatabaseSync,
  object: CustomObject,
  entries: CreateEntry[],
  scope?: DealScope,
): void {
  const filled = new Set<string>();
  for (const entry of entries) {
    const field = requireActiveField(db, entry.fieldId, object);
    if (canonicalValue(db, field, entry.value, null) !== null) {
      filled.add(field.id);
    }
  }
  const missing = customFields(db, object, false, scope).filter(
    (field) => field.required && !filled.has(field.id),
  );
  if (missing.length > 0) {
    // Each issue names the form input (`cf_<id>`), so the page marks the field beside it as well.
    const issues = missing.map((field) => ({ path: `cf_${field.id}`, text: 'is required.' }));
    throw new AppError(
      400,
      `${missing.map((field) => field.label).join(', ')}: required`,
      undefined,
      issues,
    );
  }
}

/**
 * Saves the custom values of a form that just created a record, in the same transaction, and adds
 * their audit entry to the outcome. When values are posted, required fields must be filled; a
 * create without them (an import, concept intake) is left alone.
 */
export function withCustomValues(
  db: DatabaseSync,
  outcome: HandlerOutcome,
  object: CustomObject,
  entries: CreateEntry[] | undefined,
  now: string,
  scope?: DealScope,
): HandlerOutcome {
  if (!entries) {
    return outcome;
  }
  requireFilled(db, object, entries, scope);
  const changes: Change[] = [];
  for (const entry of entries) {
    const field = requireActiveField(db, entry.fieldId, object);
    if (scope !== undefined && !appliesToDeal(field, scope)) {
      continue;
    }
    const change = writeValue(db, field, outcome.recordId, entry.value, now);
    if (change) {
      changes.push(change);
    }
  }
  if (changes.length === 0) {
    return outcome;
  }
  const { recordType, recordId, before, after } = outcomeOf(
    object,
    outcome.recordId,
    changes,
    null,
  );
  const audit = { recordType, recordId, before, after };
  return { ...outcome, related: [...(outcome.related ?? []), audit] };
}

export const customValueCommands: CommandRegistry = {
  'customValue.set': setValue,
  'customValue.setMany': setManyValues,
};

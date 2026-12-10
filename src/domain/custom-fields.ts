import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { defineList } from './choices.ts';
import type { Vocabulary } from './choices.ts';

export const CUSTOM_OBJECTS = ['contact', 'company', 'deal', 'loan', 'referral_source'] as const;
export type CustomObject = (typeof CUSTOM_OBJECTS)[number];

export const CUSTOM_KINDS: readonly (readonly [string, string])[] = [
  ['text', 'Text'],
  ['long_text', 'Long text'],
  ['number', 'Number'],
  ['money', 'Money'],
  ['date', 'Date'],
  ['choice', 'Choice'],
  ['yes_no', 'Yes or no'],
  ['user', 'Person (staff)'],
];

export const OBJECT_TITLES: Record<CustomObject, string> = {
  contact: 'Contacts',
  company: 'Companies',
  deal: 'Deals',
  loan: 'Loans',
  referral_source: 'Referral sources',
};

/** The table each object's records live in. */
export const OBJECT_TABLES: Record<CustomObject, string> = {
  contact: 'contacts',
  company: 'companies',
  deal: 'deals',
  loan: 'loans',
  referral_source: 'referral_sources',
};

export type CustomField = {
  id: string;
  object: CustomObject;
  key: string;
  label: string;
  kind: string;
  choice_list: string | null;
  required: number;
  position: number;
  archived_at: string | null;
  help_text: string | null;
  filterable: number;
  show_in_list: number;
  version: number;
};

export const YES_NO: Vocabulary = [
  ['1', 'Yes'],
  ['0', 'No'],
];

/** The audit-image key a field's value is stored under. */
export function auditKey(fieldId: string): string {
  return `custom:${fieldId}`;
}

export function isCustomObject(value: string): value is CustomObject {
  return (CUSTOM_OBJECTS as readonly string[]).includes(value);
}

/** Fields of an object in position order; archived ones only on request. */
export function customFields(
  db: DatabaseSync,
  object: CustomObject,
  includeArchived = false,
): CustomField[] {
  const filter = includeArchived ? '' : 'AND archived_at IS NULL';
  return db
    .prepare(`SELECT * FROM custom_fields WHERE object = ? ${filter} ORDER BY position, key`)
    .all(object) as CustomField[];
}

export function customFieldById(db: DatabaseSync, id: string): CustomField | undefined {
  return db.prepare('SELECT * FROM custom_fields WHERE id = ?').get(id) as CustomField | undefined;
}

export type StoredValue = { value: string; version: number };

/** A record's filled values by field id. */
export function customValues(
  db: DatabaseSync,
  object: CustomObject,
  recordId: string,
): Map<string, StoredValue> {
  const rows = db
    .prepare(
      // Callers show a deal's or loan's values only on a page that already passed requireVisible.
      `SELECT ${SIGHT_CHECKED} field_id, value, version FROM custom_values WHERE object = ? AND record_id = ?`,
    )
    .all(object, recordId) as { field_id: string; value: string; version: number }[];
  return new Map(rows.map((row) => [row.field_id, { value: row.value, version: row.version }]));
}

const vocabularies = new Map<string, Vocabulary>();

/** The vocabulary of a choice field's list; one object per list name, so the choice cache finds its rows. */
export function customVocabulary(listName: string): Vocabulary {
  let found = vocabularies.get(listName);
  if (!found) {
    found = defineList(listName, []);
    vocabularies.set(listName, found);
  }
  return found;
}

export function fieldVocabulary(field: Pick<CustomField, 'kind' | 'choice_list'>): Vocabulary {
  if (field.kind === 'yes_no') {
    return YES_NO;
  }
  return customVocabulary(field.choice_list ?? '');
}

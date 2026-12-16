import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { defineList } from './choices.ts';
import type { Vocabulary } from './choices.ts';
import { PRODUCTS, labelOf } from './vocab.ts';

export const CUSTOM_OBJECTS = ['contact', 'company', 'deal', 'loan', 'referral_source'] as const;
export type CustomObject = (typeof CUSTOM_OBJECTS)[number];

export const CUSTOM_KINDS: readonly (readonly [string, string])[] = [
  ['text', 'Text'],
  ['long_text', 'Long text'],
  ['number', 'Number'],
  ['money', 'Money'],
  ['percent', 'Percent'],
  ['date', 'Date'],
  ['choice', 'Choice'],
  ['multi_choice', 'Several choices'],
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
  products: string | null;
  pipelines: string | null;
  section: string | null;
  version: number;
};

export type FieldGroup = { section: string | null; fields: CustomField[] };

/**
 * Fields grouped by section, in position order within each: fields without a section first, then
 * each section in the order its first field comes.
 */
export function sectionGroups(fields: readonly CustomField[]): FieldGroup[] {
  const groups = new Map<string | null, CustomField[]>([[null, []]]);
  for (const field of fields) {
    groups.set(field.section, [...(groups.get(field.section) ?? []), field]);
  }
  return [...groups].flatMap(([section, members]) =>
    members.length ? [{ section, fields: members }] : [],
  );
}

/** Fields in the order a record page shows them: grouped by section. */
export function inSectionOrder(fields: readonly CustomField[]): CustomField[] {
  return sectionGroups(fields).flatMap((group) => group.fields);
}

/** Where a deal sits, for the fields limited to some pipelines or products. */
export type DealScope = { product: string; pipelineId: string };

/** Kinds whose options are a choice list of their own. */
export const LISTED_KINDS = ['choice', 'multi_choice'];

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

function listed(keys: string | null, key: string): boolean {
  return keys === null || keys.split(',').includes(key);
}

/** Whether a field applies to a deal: its pipeline and its product must both be in the field's limits. */
export function appliesToDeal(
  field: Pick<CustomField, 'products' | 'pipelines'>,
  scope: DealScope,
): boolean {
  return listed(field.products, scope.product) && listed(field.pipelines, scope.pipelineId);
}

/**
 * Fields of an object in position order; archived ones only on request. With a deal's scope, fields
 * meant for other pipelines or products are left out (their values stay stored).
 */
export function customFields(
  db: DatabaseSync,
  object: CustomObject,
  includeArchived = false,
  scope?: DealScope,
): CustomField[] {
  const filter = includeArchived ? '' : 'AND archived_at IS NULL';
  const rows = db
    .prepare(`SELECT * FROM custom_fields WHERE object = ? ${filter} ORDER BY position, key`)
    .all(object) as CustomField[];
  return scope === undefined ? rows : rows.filter((field) => appliesToDeal(field, scope));
}

/** The product names a field is limited to, as people read them. */
export function productNames(products: string): string {
  return products
    .split(',')
    .map((key) => labelOf(PRODUCTS, key))
    .join(', ');
}

/** The pipeline names a field is limited to, as people read them. */
export function pipelineNames(db: DatabaseSync, pipelines: string): string {
  return pipelines
    .split(',')
    .map((id) => {
      const row = db.prepare('SELECT name FROM pipelines WHERE id = ?').get(id) as
        { name: string } | undefined;
      return row?.name ?? 'removed pipeline';
    })
    .join(', ');
}

/** Where a field shows, in one line: "SBA lending · SBA 7(a), SBA 504", or "All deals". */
export function scopeLine(db: DatabaseSync, field: Pick<CustomField, 'products' | 'pipelines'>) {
  const parts = [
    field.pipelines ? pipelineNames(db, field.pipelines) : '',
    field.products ? productNames(field.products) : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'All deals';
}

/** A deal's pipeline and product, for the pages and forms that hide fields not meant for it. */
export function dealScope(db: DatabaseSync, dealId: string): DealScope | undefined {
  const row = db
    .prepare(`SELECT ${SIGHT_CHECKED} product, pipeline_id FROM deals WHERE id = ?`)
    .get(dealId) as { product: string; pipeline_id: string } | undefined;
  return row && { product: row.product, pipelineId: row.pipeline_id };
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

import type { DatabaseSync } from 'node:sqlite';
import { YES_NO, customFields, customVocabulary } from '../domain/custom-fields.ts';
import type { CustomField, CustomObject } from '../domain/custom-fields.ts';
import { builderObject } from './builder-fields.ts';
import type { BuilderField, BuilderObject, FieldType } from './builder-fields.ts';
import { TABLEAU_KEY_PREFIX, tableauFields } from './builder-tableau.ts';

export const CUSTOM_KEY_PREFIX = 'custom:';

/** The report objects that carry custom fields, and the record type each one is. */
const CUSTOM_OF_REPORT: Record<string, CustomObject> = {
  contacts: 'contact',
  companies: 'company',
  deals: 'deal',
  loans: 'loan',
  referral_sources: 'referral_source',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A custom field or a Tableau column: checked against the database when the report runs. */
export function isCustomKey(key: string): boolean {
  return key.startsWith(CUSTOM_KEY_PREFIX) || key.startsWith(TABLEAU_KEY_PREFIX);
}

/** The field's value for the row being reported on. The id is checked to be a UUID before it enters SQL. */
function valueSql(field: CustomField, idSql: string): string {
  return `(SELECT cv.value FROM custom_values cv WHERE cv.field_id = '${field.id}' AND cv.record_id = ${idSql} AND {visible:custom_values:cv})`;
}

/** Numeric kinds: how the stored text is cast and the report type it becomes. */
const NUMERIC_KINDS: Record<string, { cast: string; type: FieldType }> = {
  number: { cast: 'REAL', type: 'number' },
  money: { cast: 'INTEGER', type: 'money' },
  percent: { cast: 'INTEGER', type: 'bps' },
};

const LIST_NAME = /^custom:[a-z_]+:[a-z0-9_]+$/;

/** Several choices as their labels in list order, so the text filter "contains" finds a label. */
function choiceLabelsSql(field: CustomField, value: string): string {
  const list = LIST_NAME.test(field.choice_list ?? '') ? field.choice_list : '';
  return `(SELECT group_concat(label, ', ') FROM (SELECT ch.label FROM choice_values ch
    WHERE ch.list = '${list}' AND instr(',' || ${value} || ',', ',' || ch.value || ',') > 0
    ORDER BY ch.position))`;
}

function reportField(field: CustomField, idSql: string): BuilderField {
  const value = valueSql(field, idSql);
  const base = {
    key: `${CUSTOM_KEY_PREFIX}${field.id}`,
    label: field.archived_at ? `${field.label} (archived)` : field.label,
  };
  const numeric = NUMERIC_KINDS[field.kind];
  if (numeric) {
    return { ...base, sql: `CAST(${value} AS ${numeric.cast})`, type: numeric.type };
  }
  switch (field.kind) {
    case 'multi_choice':
      return { ...base, sql: choiceLabelsSql(field, value), type: 'text' };
    case 'date':
      return { ...base, sql: value, type: 'date' };
    case 'choice':
      return {
        ...base,
        sql: value,
        type: 'vocab',
        vocab: customVocabulary(field.choice_list ?? ''),
      };
    case 'yes_no':
      return { ...base, sql: value, type: 'vocab', vocab: YES_NO };
    case 'user':
      return {
        ...base,
        sql: `(SELECT u.display_name FROM users u WHERE u.id = ${value})`,
        type: 'user',
        filterSql: value,
      };
    default:
      return { ...base, sql: value, type: 'text' };
  }
}

/** A report object with its record type's custom fields added as columns and filters. */
export function resolveObject(db: DatabaseSync, key: string): BuilderObject | undefined {
  const object = builderObject(key);
  const customObject = CUSTOM_OF_REPORT[key];
  if (!object || !customObject) {
    return object;
  }
  const tableau = key === 'companies' ? tableauFields(db) : [];
  const extra = customFields(db, customObject, true)
    .filter((field) => UUID.test(field.id))
    .map((field) => reportField(field, object.idSql));
  return { ...object, fields: [...object.fields, ...extra, ...tableau] };
}

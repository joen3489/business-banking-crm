import type { DatabaseSync } from 'node:sqlite';
import type { BuilderField, BuilderObject } from '../../reports/builder-fields.ts';
import { CUSTOM_KEY_PREFIX } from '../../reports/builder-custom.ts';
import { TABLEAU_KEY_PREFIX } from '../../reports/builder-tableau.ts';
import type { Option } from './widgets.ts';

/** What each report object's own columns are called in the column list. */
const OWN_HEADING: Record<string, string> = {
  deals: 'Deal',
  companies: 'Company',
  contacts: 'Contact',
  loans: 'Loan',
  memberships: 'Membership',
  activities: 'Activity',
  tasks: 'Task',
  referral_sources: 'Referral source',
};

/** The table alias a column reads from says which record it belongs to. */
const ALIAS_HEADING: Record<string, string> = {
  c: 'Company',
  k: 'Contact',
  d: 'Deal',
  p: 'Pipeline and stage',
  s: 'Pipeline and stage',
  r: 'Referral source',
  ou: 'Owner and team',
  tu: 'Owner and team',
};

const ACTIVITY_KEYS = ['last_activity', 'next_task', 'next_task_due'];

/** Columns whose key alone says where they belong, whatever their SQL reads from. */
function headingByKey(key: string): string | null {
  if (key.startsWith(CUSTOM_KEY_PREFIX)) {
    return 'Custom fields';
  }
  if (key.startsWith(TABLEAU_KEY_PREFIX)) {
    return 'From Tableau';
  }
  if (key === 'relationship_manager') {
    return 'Owner and team';
  }
  return ACTIVITY_KEYS.includes(key) ? 'Activity and tasks' : null;
}

function headingOf(object: BuilderObject, field: BuilderField): string {
  const own = OWN_HEADING[object.key] ?? object.label;
  const ownAlias = /^(\w+)\./.exec(object.idSql)?.[1];
  const alias = /^(\w+)\./.exec(field.sql)?.[1];
  if (!alias || alias === ownAlias) {
    return headingByKey(field.key) ?? own;
  }
  return headingByKey(field.key) ?? ALIAS_HEADING[alias] ?? own;
}

export type ColumnGroup = { heading: string; fields: BuilderField[] };

/** The object's columns under sub-headings by the record they come from, the object's own first. */
export function columnGroups(object: BuilderObject): ColumnGroup[] {
  const groups = new Map<string, BuilderField[]>();
  for (const field of object.fields) {
    const heading = headingOf(object, field);
    groups.set(heading, [...(groups.get(heading) ?? []), field]);
  }
  const own = OWN_HEADING[object.key] ?? object.label;
  const ordered = [...groups.entries()].sort(
    ([left], [right]) => Number(right === own) - Number(left === own),
  );
  return ordered.map(([heading, fields]) => ({ heading, fields }));
}

/**
 * Pipeline and stage are text in the data but a short fixed list in practice: a filter on them
 * offers the names to pick from. Other fields return null.
 */
export function nameChoices(db: DatabaseSync, fieldKey: string): Option[] | null {
  const sql =
    fieldKey === 'pipeline'
      ? 'SELECT name FROM pipelines WHERE archived = 0 ORDER BY position'
      : fieldKey === 'stage'
        ? `SELECT s.name FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
           WHERE s.archived = 0 AND p.archived = 0 GROUP BY s.name ORDER BY min(p.position), min(s.position)`
        : null;
  if (!sql) {
    return null;
  }
  const rows = db.prepare(sql).all() as { name: string }[];
  return rows.map((row) => [row.name, row.name] as const);
}

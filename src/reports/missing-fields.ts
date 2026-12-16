import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Actor } from '../auth/actor.ts';
import {
  CUSTOM_OBJECTS,
  OBJECT_TITLES,
  appliesToDeal,
  customFields,
} from '../domain/custom-fields.ts';
import type { CustomField, CustomObject } from '../domain/custom-fields.ts';
import { anyStageRules, missingInStage } from '../domain/stage-rules.ts';
import { companyPath, contactPath, dealPath, loanPath, referralSourcePath } from '../http/paths.ts';
import type { Cell, ReportContext, Section } from './table.ts';

/** An open record; `product` and `pipeline_id` are a deal's, so fields scoped elsewhere are not asked of it. */
type OpenRecord = {
  id: string;
  name: string;
  owner: string | null;
  product: string | null;
  pipeline_id: string | null;
  stage_id: string | null;
};

type Source = {
  from: string;
  name: string;
  ownerColumn: string;
  open: string;
  path: (id: string) => string;
};

/** Where each record type's open records live, who owns them, and what "open" means. */
const SOURCES: Record<CustomObject, Source> = {
  contact: {
    from: 'contacts t',
    name: 't.display_name',
    ownerColumn: 't.owner_id',
    open: 't.archived_at IS NULL',
    path: contactPath,
  },
  company: {
    from: 'companies t',
    name: 't.legal_name',
    ownerColumn: 't.owner_id',
    open: 't.archived_at IS NULL',
    path: companyPath,
  },
  deal: {
    from: 'deals t',
    name: 't.name',
    ownerColumn: 't.owner_id',
    open: "t.status = 'open'",
    path: dealPath,
  },
  loan: {
    from: 'loans t LEFT JOIN companies c ON c.id = t.borrower_company_id',
    name: "coalesce(t.loan_number || ' ', '') || coalesce(c.legal_name, 'Borrower not linked')",
    ownerColumn: 't.officer_id',
    open: "t.status IN ('pending', 'booked')",
    path: loanPath,
  },
  referral_source: {
    from: 'referral_sources t',
    name: 't.name',
    ownerColumn: 't.owner_id',
    open: 't.active = 1',
    path: referralSourcePath,
  },
};

/** Bankers see their own records; everyone else (managers, admins, analysts) sees all of them. */
function openRecords(db: DatabaseSync, actor: Actor, object: CustomObject): OpenRecord[] {
  const source = SOURCES[object];
  const own = actor.role === 'banker';
  const sight = sightOf(db, actor);
  const seen = ['deal', 'loan'].includes(object)
    ? ` AND ${visibleSql(sight, `${object}s`, 't')}`
    : '';
  const scope = `${seen}${own ? ` AND ${source.ownerColumn} = ?` : ''}`;
  return db
    .prepare(
      `SELECT t.id, ${source.name} AS name, u.display_name AS owner,
              ${object === 'deal' ? 't.product' : 'NULL'} AS product,
              ${object === 'deal' ? 't.pipeline_id' : 'NULL'} AS pipeline_id,
              ${object === 'deal' ? 't.stage_id' : 'NULL'} AS stage_id
       FROM ${source.from} LEFT JOIN users u ON u.id = ${source.ownerColumn}
       WHERE ${source.open} ${scope}
       ORDER BY name COLLATE NOCASE, t.id`,
    )
    .all(...(own ? [actor.id] : [])) as OpenRecord[];
}

function heldFields(
  db: DatabaseSync,
  actor: Actor,
  object: CustomObject,
): Map<string, Set<string>> {
  const rows = db
    .prepare(
      `SELECT record_id, field_id FROM custom_values
       WHERE object = ? AND ${visibleSql(sightOf(db, actor), 'custom_values', 'custom_values')}`,
    )
    .all(object) as { record_id: string; field_id: string }[];
  const held = new Map<string, Set<string>>();
  for (const row of rows) {
    held.set(row.record_id, (held.get(row.record_id) ?? new Set()).add(row.field_id));
  }
  return held;
}

/** The labels a record lacks: required custom fields, and for a deal its stage's requirements. */
function missingLabels(
  db: DatabaseSync,
  record: OpenRecord,
  required: CustomField[],
  held: Set<string> | undefined,
): string[] {
  const fields = required
    .filter(
      (field) =>
        !held?.has(field.id) &&
        (record.product === null ||
          appliesToDeal(field, { product: record.product, pipelineId: record.pipeline_id ?? '' })),
    )
    .map((field) => field.label);
  const staged = record.stage_id ? missingInStage(db, record.id, record.stage_id) : [];
  return [...new Set([...fields, ...staged])];
}

function sectionFor(db: DatabaseSync, actor: Actor, object: CustomObject): Section {
  const required = customFields(db, object).filter((field) => field.required === 1);
  const held = heldFields(db, actor, object);
  const rows: Cell[][] = [];
  const staged = object === 'deal' && anyStageRules(db);
  for (const record of required.length || staged ? openRecords(db, actor, object) : []) {
    const missing = missingLabels(db, record, required, held.get(record.id));
    if (missing.length > 0) {
      rows.push([
        { text: record.name, href: SOURCES[object].path(record.id) },
        record.owner ?? 'Unassigned',
        missing.join(', '),
      ]);
    }
  }
  return {
    slug: object === 'company' ? 'companies' : `${object}s`,
    title: OBJECT_TITLES[object],
    headers: ['Record', 'Owner', 'Missing'],
    rows,
    numeric: [],
    empty:
      required.length || staged
        ? 'No open record is missing a required field.'
        : 'This record type has no required custom fields.',
  };
}

/** Open records missing a required custom field, one table per record type. */
export function missingFieldSections(context: ReportContext): Section[] {
  return CUSTOM_OBJECTS.map((object) => sectionFor(context.db, context.actor, object));
}

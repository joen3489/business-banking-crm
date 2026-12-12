import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import {
  idField,
  insertRow,
  optionalId,
  optionalText,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
  WRITERS,
} from './shared.ts';
import type { Row } from './shared.ts';

export const RELATION_KINDS = ['parent_of', 'affiliate', 'common_owner', 'other'] as const;
const kindField = z.enum(RELATION_KINDS);

type RelationRow = Row & { company_a_id: string; company_b_id: string; kind: string };
type Ends = { a: string; b: string };

/**
 * Which company goes in which column. `parent_of` reads "a is the parent of b", so the parent goes
 * first; the other kinds have no direction and keep the lower id first so a pair has one form.
 */
function endsOf(kind: string, first: string, second: string, parentId: string | null): Ends {
  if (kind === 'parent_of') {
    if (parentId !== first && parentId !== second) {
      throw new AppError(400, 'Say which of the two companies is the parent');
    }
    return parentId === first ? { a: first, b: second } : { a: second, b: first };
  }
  return first < second ? { a: first, b: second } : { a: second, b: first };
}

function requireLinkable(db: DatabaseSync, id: string): void {
  const company = requireRow<Row & { merged_into_id: string | null }>(
    db,
    'companies',
    id,
    'Company',
  );
  if (company.merged_into_id !== null) {
    throw new AppError(409, 'That company was merged into another; link the other one');
  }
}

function refuseDuplicate(db: DatabaseSync, first: string, second: string, ownId?: string): void {
  const found = db
    .prepare(
      `SELECT id FROM company_relations
       WHERE min(company_a_id, company_b_id) = min(?1, ?2)
         AND max(company_a_id, company_b_id) = max(?1, ?2)`,
    )
    .get(first, second) as { id: string } | undefined;
  if (found && found.id !== ownId) {
    throw new AppError(409, 'Those two companies are already linked');
  }
}

const companyRelationAdd = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    otherCompanyId: idField,
    kind: kindField,
    /** For `parent_of`: the parent; it defaults to `companyId`. */
    parentId: optionalId,
    note: optionalText(300),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (input.companyId === input.otherCompanyId) {
      throw new AppError(400, 'A company cannot be related to itself');
    }
    requireLinkable(db, input.companyId);
    requireLinkable(db, input.otherCompanyId);
    refuseDuplicate(db, input.companyId, input.otherCompanyId);
    const ends = endsOf(
      input.kind,
      input.companyId,
      input.otherCompanyId,
      input.parentId ?? input.companyId,
    );
    const id = insertRow(db, 'company_relations', now, {
      company_a_id: ends.a,
      company_b_id: ends.b,
      kind: input.kind,
      note: input.note,
      created_by: actor.id,
    });
    return reload(db, 'company_relations', 'company_relation', id, null);
  },
});

const companyRelationUpdate = defineCommand({
  schema: z.strictObject({
    id: idField,
    kind: kindField,
    parentId: optionalId,
    note: optionalText(300),
  }),
  roles: WRITERS,
  currentVersion: versionOf('company_relations'),
  handler: ({ db, input, now }) => {
    const before = requireRow<RelationRow>(db, 'company_relations', input.id, 'Relation');
    const keptParent = before.kind === 'parent_of' ? before.company_a_id : null;
    const ends = endsOf(
      input.kind,
      before.company_a_id,
      before.company_b_id,
      input.parentId ?? keptParent,
    );
    updateRow(db, 'company_relations', input.id, now, {
      company_a_id: ends.a,
      company_b_id: ends.b,
      kind: input.kind,
      note: input.note,
    });
    return reload(db, 'company_relations', 'company_relation', input.id, before);
  },
});

const companyRelationRemove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('company_relations'),
  handler: ({ db, input }) => {
    const before = requireRow<RelationRow>(db, 'company_relations', input.id, 'Relation');
    db.prepare('DELETE FROM company_relations WHERE id = ?').run(input.id);
    return outcome('company_relation', input.id, before, null);
  },
});

export const companyRelationCommands = {
  'companyRelation.add': companyRelationAdd,
  'companyRelation.update': companyRelationUpdate,
  'companyRelation.remove': companyRelationRemove,
};

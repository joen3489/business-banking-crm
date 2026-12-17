import type { DatabaseSync } from 'node:sqlite';
import { unitVisible } from '../auth/sight.ts';
import { z } from 'zod';
import { PRODUCT_FAMILIES, RELATIONSHIP_TIERS, TEAM_ROLES, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ADMIN_ONLY,
  WRITERS,
  idField,
  insertRow,
  optionalDate,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

function cadenceOf(db: DatabaseSync, tier: string): { version: number } | undefined {
  return db.prepare('SELECT version FROM relationship_tier_cadences WHERE tier = ?').get(tier) as
    { version: number } | undefined;
}

/**
 * An admin sets how many days a company of a tier may go without a call, meeting or email. It takes
 * the cadence's version (none for a tier that has no cadence yet), so a stale form is refused.
 */
const setCadence = defineCommand({
  schema: z.strictObject({
    tier: vocabField(RELATIONSHIP_TIERS),
    cadenceDays: z.number().int().min(1).max(3650),
  }),
  roles: ADMIN_ONLY,
  currentVersion: (db, input) => cadenceOf(db, input.tier)?.version,
  createsWhenMissing: true,
  handler: ({ db, input, now }) => {
    const before = db
      .prepare('SELECT * FROM relationship_tier_cadences WHERE tier = ?')
      .get(input.tier) as Row | undefined;
    if (before) {
      updateRow(db, 'relationship_tier_cadences', before.id, now, {
        cadence_days: input.cadenceDays,
      });
      return reload(db, 'relationship_tier_cadences', 'tier_cadence', before.id, before);
    }
    const id = insertRow(db, 'relationship_tier_cadences', now, {
      tier: input.tier,
      cadence_days: input.cadenceDays,
    });
    return reload(db, 'relationship_tier_cadences', 'tier_cadence', id, null);
  },
});

/** Sets or clears a company's relationship tier on its own, as the edit form does with the rest. */
const setTier = defineCommand({
  schema: z.strictObject({ id: idField, tier: vocabField(RELATIONSHIP_TIERS).nullable() }),
  roles: WRITERS,
  currentVersion: versionOf('companies'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'companies', input.id, 'Company');
    updateRow(db, 'companies', input.id, now, { tier: input.tier });
    return reload(db, 'companies', 'company', input.id, before);
  },
});

/**
 * Adds a person to a company's relationship team in a role. Companies are a shared directory, so a
 * team row is directory data and grants no sight into any team's deals or loans.
 */
const addMember = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    userId: idField,
    role: vocabField(TEAM_ROLES),
    sinceOn: optionalDate,
  }),
  roles: WRITERS,
  handler: ({ db, actor, sight, input, now }) => {
    const company = requireRow<Row & { archived_at: string | null }>(
      db,
      'companies',
      input.companyId,
      'Company',
    );
    if (company.archived_at) {
      throw new AppError(409, 'This company is archived');
    }
    const user = requireRow<Row & { status: string; unit_id: string }>(
      db,
      'users',
      input.userId,
      'Person',
    );
    if (user.id !== actor.id && !unitVisible(sight, user.unit_id)) {
      throw new AppError(404, 'Person not found');
    }
    if (user.status !== 'active') {
      throw new AppError(409, 'This person no longer uses the CRM');
    }
    const id = insertRow(db, 'company_team', now, {
      company_id: company.id,
      user_id: user.id,
      role: input.role,
      since_on: input.sinceOn,
      created_by: actor.id,
    });
    return reload(db, 'company_team', 'company_team', id, null);
  },
});

const removeMember = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('company_team'),
  handler: ({ db, input }) => {
    const before = requireRow<Row>(db, 'company_team', input.id, 'Team member');
    db.prepare('DELETE FROM company_team WHERE id = ?').run(input.id);
    return outcome('company_team', input.id, before, null);
  },
});

/** An admin maps a kept Tableau column to a product family, or clears the mapping (family null). */
const mapHoldingColumn = defineCommand({
  schema: z.strictObject({
    feedId: idField,
    columnKey: idField,
    family: vocabField(PRODUCT_FAMILIES).nullable(),
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    const kept = db
      .prepare('SELECT 1 FROM tableau_columns WHERE feed_id = ? AND column_key = ?')
      .get(input.feedId, input.columnKey);
    if (!kept) {
      throw new AppError(404, 'Column not found');
    }
    const before = db
      .prepare('SELECT * FROM holding_columns WHERE feed_id = ? AND column_key = ?')
      .get(input.feedId, input.columnKey) as Row | undefined;
    if (input.family === null) {
      if (before) {
        db.prepare('DELETE FROM holding_columns WHERE id = ?').run(before.id);
      }
      return outcome('holding_column', before?.id ?? input.feedId, before ?? null, null);
    }
    if (before) {
      updateRow(db, 'holding_columns', before.id, now, { family: input.family });
      return reload(db, 'holding_columns', 'holding_column', before.id, before);
    }
    const id = insertRow(db, 'holding_columns', now, {
      feed_id: input.feedId,
      column_key: input.columnKey,
      family: input.family,
    });
    return reload(db, 'holding_columns', 'holding_column', id, null);
  },
});

export const coverageCommands: CommandRegistry = {
  'relationshipTier.setCadence': setCadence,
  'company.setTier': setTier,
  'companyTeam.add': addMember,
  'companyTeam.remove': removeMember,
  'holdingColumn.map': mapHoldingColumn,
};

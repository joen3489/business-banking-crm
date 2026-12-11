import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import type { FeedRow } from '../tableau/feeds.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, idField, insertRow, reload, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

/** The actor a sync runs as; each run adds the feed and run to `via`, so the audit log names them. */
export function tableauActor(feedId: string, runId: string): Actor {
  return {
    id: 'system:tableau',
    name: 'Tableau sync',
    role: 'admin',
    via: `tableau feed ${feedId} run ${runId}`,
  };
}

type SourceRow = Row & {
  company_id: string;
  feed_id: string;
  managed_in_crm: number;
  previous_owner_id: string | null;
};
type CompanyRow = Row & { owner_id: string | null };

const SET_IN_TABLEAU = 'Set in Tableau. Change it there; the CRM follows on the next sync.';

/** A company whose manager Tableau sets cannot be reassigned by hand, unless an admin opted it out. */
export function assertRmNotFromTableau(db: DatabaseSync, actor: Actor, companyId: string): void {
  if (actor.id === 'system:tableau') {
    return;
  }
  const source = db
    .prepare('SELECT managed_in_crm FROM company_rm_source WHERE company_id = ?')
    .get(companyId) as { managed_in_crm: number } | undefined;
  if (source && source.managed_in_crm === 0) {
    throw new AppError(409, SET_IN_TABLEAU);
  }
}

type Setting = { feed: FeedRow; runId: string; companyId: string; userId: string; now: string };

/**
 * Makes the user the company's official relationship manager (`companies.owner_id`) because the
 * report says so. Returns the company's audit entry, or null when nothing changes: the company
 * is managed in the CRM, or another feed holds it and this one is not the primary source.
 */
export function setOfficialRm(db: DatabaseSync, set: Setting): AuditEntry | null {
  const { feed, runId, companyId, userId, now } = set;
  const source = db
    .prepare('SELECT * FROM company_rm_source WHERE company_id = ?')
    .get(companyId) as SourceRow | undefined;
  if (source?.managed_in_crm === 1 || (source && source.feed_id !== feed.id && !feed.is_primary)) {
    return null;
  }
  const before = requireRow<CompanyRow>(db, 'companies', companyId, 'Company');
  const moved = before.owner_id !== userId;
  if (!source) {
    db.prepare(
      `INSERT INTO company_rm_source (company_id, feed_id, run_id, previous_owner_id, changed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(companyId, feed.id, runId, before.owner_id, now, now);
  } else if (moved || source.feed_id !== feed.id) {
    db.prepare(
      `UPDATE company_rm_source SET feed_id = ?, run_id = ?, previous_owner_id = ?, changed_at = ?,
         version = version + 1, updated_at = ? WHERE company_id = ?`,
    ).run(feed.id, runId, before.owner_id, now, now, companyId);
  }
  if (!moved) {
    return null;
  }
  updateRow(db, 'companies', companyId, now, { owner_id: userId });
  const after = requireRow<CompanyRow>(db, 'companies', companyId, 'Company');
  return { recordType: 'company', recordId: companyId, before, after };
}

export const tableauCompanyManageRm = defineCommand({
  schema: z.strictObject({ companyId: idField, managedInCrm: z.boolean() }),
  roles: ADMIN_ONLY,
  currentVersion: (db, input) =>
    (
      db
        .prepare('SELECT version FROM company_rm_source WHERE company_id = ?')
        .get(input.companyId) as Row | undefined
    )?.version,
  handler: ({ db, input, now }) => {
    const before = db
      .prepare('SELECT * FROM company_rm_source WHERE company_id = ?')
      .get(input.companyId) as (SourceRow & { id?: string }) | undefined;
    if (!before) {
      throw new AppError(404, 'Tableau does not set this company relationship manager');
    }
    db.prepare(
      `UPDATE company_rm_source SET managed_in_crm = ?, version = version + 1, updated_at = ?
       WHERE company_id = ?`,
    ).run(input.managedInCrm ? 1 : 0, now, input.companyId);
    const after = db
      .prepare('SELECT * FROM company_rm_source WHERE company_id = ?')
      .get(input.companyId) as SourceRow;
    return {
      recordType: 'company_rm_source',
      recordId: input.companyId,
      before,
      after,
      result: { id: input.companyId, version: after.version },
    };
  },
});

export const tableauRmMap = defineCommand({
  schema: z.strictObject({
    value: z.string().trim().toLowerCase().min(1).max(200),
    userId: idField,
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    const user = db
      .prepare("SELECT id FROM users WHERE id = ? AND status = 'active'")
      .get(input.userId);
    if (!user) {
      throw new AppError(400, 'Choose a user who has an active account');
    }
    const taken = db.prepare('SELECT 1 FROM tableau_rm_map WHERE value_text = ?').get(input.value);
    if (taken) {
      throw new AppError(409, 'That Tableau value is already mapped. Remove its mapping first.');
    }
    const id = insertRow(db, 'tableau_rm_map', now, {
      value_text: input.value,
      user_id: input.userId,
      created_by: actor.id,
    });
    return reload(db, 'tableau_rm_map', 'tableau_rm_map', id, null);
  },
});

export const tableauRmUnmap = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: (db, input) =>
    (db.prepare('SELECT version FROM tableau_rm_map WHERE id = ?').get(input.id) as Row | undefined)
      ?.version,
  handler: ({ db, input }) => {
    const before = requireRow<Row>(db, 'tableau_rm_map', input.id, 'Mapping');
    db.prepare('DELETE FROM tableau_rm_map WHERE id = ?').run(input.id);
    return {
      recordType: 'tableau_rm_map',
      recordId: input.id,
      before,
      after: null,
      result: { id: input.id, version: before.version },
    };
  },
});

export const tableauRmCommands: CommandRegistry = {
  'tableauCompany.manageRm': tableauCompanyManageRm,
  'tableauRm.map': tableauRmMap,
  'tableauRm.unmap': tableauRmUnmap,
};

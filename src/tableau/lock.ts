import type { DatabaseSync } from 'node:sqlite';

/**
 * The one rule for "the manager of this company is set in Tableau": the company has a Tableau
 * source that the admin has not switched to the CRM, the source feed is active and still a manager
 * source, and the manager it set is an active user. Once any of those stops being true the lock
 * lapses and the manager can be changed by hand. `alias` names the companies table in the query.
 */
export function tableauLockSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM company_rm_source lock_s
    JOIN tableau_feeds lock_f ON lock_f.id = lock_s.feed_id
    JOIN users lock_u ON lock_u.id = ${alias}.owner_id
    WHERE lock_s.company_id = ${alias}.id AND lock_s.managed_in_crm = 0
      AND lock_f.active = 1 AND lock_f.role = 'rm_source' AND lock_u.status = 'active')`;
}

export function isRmSetInTableau(db: DatabaseSync, companyId: string): boolean {
  const sql = `SELECT 1 FROM companies c WHERE c.id = ? AND ${tableauLockSql('c')}`;
  return db.prepare(sql).get(companyId) !== undefined;
}

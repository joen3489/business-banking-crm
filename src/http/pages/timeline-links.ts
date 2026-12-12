import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { LINK_KINDS } from '../../commands/activities.ts';
import type { LinkKey } from '../../commands/activities.ts';
import { companyPath, contactPath, dealPath, loanPath, referralSourcePath } from '../paths.ts';

export type LinkedRecord = {
  linkId: string;
  activityId: string;
  key: LinkKey;
  recordId: string;
  label: string;
  name: string;
  path: string;
  source: string;
};

export const PATHS: Record<LinkKey, (id: string) => string> = {
  companyId: companyPath,
  contactId: contactPath,
  dealId: dealPath,
  loanId: loanPath,
  referralSourceId: referralSourcePath,
};

/**
 * The records each activity is linked to, in the order they were linked. A link to a deal or loan
 * the `sight` cannot see is left out, so a chip never names another team's deal.
 */
export function linkedRecords(
  db: DatabaseSync,
  sight: Sight,
  activityIds: string[],
): LinkedRecord[] {
  if (!activityIds.length) {
    return [];
  }
  const marks = activityIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT l.id, l.activity_id, l.company_id, l.contact_id, l.deal_id, l.loan_id, l.referral_source_id,
              l.link_source, c.legal_name, p.display_name, d.name AS deal_name, n.loan_number,
              r.name AS source_name
       FROM activity_links l
       LEFT JOIN companies c ON c.id = l.company_id
       LEFT JOIN contacts p ON p.id = l.contact_id
       LEFT JOIN deals d ON d.id = l.deal_id AND ${visibleSql(sight, 'deals', 'd')}
       LEFT JOIN loans n ON n.id = l.loan_id AND ${visibleSql(sight, 'loans', 'n')}
       LEFT JOIN referral_sources r ON r.id = l.referral_source_id
       WHERE l.activity_id IN (${marks})
         AND (l.deal_id IS NULL OR d.id IS NOT NULL) AND (l.loan_id IS NULL OR n.id IS NOT NULL)
       ORDER BY l.rowid`,
    )
    .all(...activityIds) as Record<string, string | null>[];
  return rows.map((row) => {
    const entry = LINK_KINDS.find(({ column }) => row[column])!;
    const names = [
      row.legal_name,
      row.display_name,
      row.deal_name,
      row.loan_number,
      row.source_name,
    ];
    const name = names.find(Boolean) ?? entry.label;
    const recordId = row[entry.column]!;
    return {
      linkId: row.id!,
      activityId: row.activity_id!,
      key: entry.key,
      recordId,
      label: `${entry.label}: ${name}`,
      name,
      path: PATHS[entry.key](recordId),
      source: row.link_source!,
    };
  });
}

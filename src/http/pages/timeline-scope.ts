import { LINK_KINDS } from '../../commands/activities.ts';
import type { LinkKey } from '../../commands/activities.ts';
import { CONTACT_DEALS_SQL, DEAL_CONTACTS_SQL } from './deal-data.ts';

export function scopeOf(target: Partial<Record<LinkKey, string>>): { key: LinkKey; id: string } {
  const entry = LINK_KINDS.find(({ key }) => target[key]);
  if (!entry) {
    throw new Error('A timeline needs a company, contact, deal, loan or referral source');
  }
  return { key: entry.key, id: target[entry.key]! };
}

/**
 * The ids of the activities that reach a record's timeline, from the indexed activity_links lookups.
 * A company's timeline also holds its deals' activity and that of the contacts now at it. A
 * contact's holds the activity of the deals they are on; a deal's holds that of its contacts since
 * the deal was created. A referral source's holds the activity of the contact or company it is
 * linked to.
 */
export function scopeSql(key: LinkKey, id: string): { sql: string; params: string[] } {
  const pick = (column: string, test: string) =>
    `SELECT activity_id FROM activity_links WHERE ${column} ${test}`;
  if (key === 'companyId') {
    return {
      sql: [
        pick('company_id', '= ?'),
        pick('deal_id', 'IN (SELECT id FROM deals WHERE company_id = ?)'),
        pick(
          'contact_id',
          'IN (SELECT contact_id FROM company_contacts WHERE company_id = ? AND ended_on IS NULL)',
        ),
      ].join(' UNION '),
      params: [id, id, id],
    };
  }
  if (key === 'contactId') {
    return {
      sql: [pick('contact_id', '= ?'), pick('deal_id', `IN (${CONTACT_DEALS_SQL})`)].join(
        ' UNION ',
      ),
      params: [id, id, id],
    };
  }
  if (key === 'dealId') {
    return {
      sql: [
        pick('deal_id', '= ?'),
        `SELECT l.activity_id FROM activity_links l JOIN activities c ON c.id = l.activity_id
         WHERE l.contact_id IN (${DEAL_CONTACTS_SQL})
           AND c.occurred_at >= (SELECT substr(created_at, 1, 10) FROM deals WHERE id = ?)`,
      ].join(' UNION '),
      params: [id, id, id, id],
    };
  }
  if (key === 'referralSourceId') {
    const linked = (column: string) =>
      pick(column, `= (SELECT ${column} FROM referral_sources WHERE id = ?)`);
    return {
      sql: [pick('referral_source_id', '= ?'), linked('contact_id'), linked('company_id')].join(
        ' UNION ',
      ),
      params: [id, id, id],
    };
  }
  const column = LINK_KINDS.find((entry) => entry.key === key)!.column;
  return { sql: pick(column, '= ?'), params: [id] };
}

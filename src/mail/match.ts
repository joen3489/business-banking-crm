import type { DatabaseSync } from 'node:sqlite';
import { ambientSight, visibleSql } from '../auth/scope.ts';
import { loadSight } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { isRole } from '../auth/actor.ts';
import { emailDomain } from '../domain/normalize.ts';

export type Addressed = {
  from: { address: string } | null;
  to: { address: string }[];
  cc: { address: string }[];
};

export type Exclusions = { addresses: Set<string>; domains: Set<string> };

/** Every address on the message that is not the credit union's own, once each. */
export function outsideAddresses(message: Addressed, ownDomains: Set<string>): string[] {
  const all = [message.from, ...message.to, ...message.cc].flatMap((person) =>
    person?.address ? [person.address.trim().toLowerCase()] : [],
  );
  const outside = all.filter((address) => !ownDomains.has(emailDomain(address)));
  return [...new Set(outside)];
}

/**
 * The contacts the addresses identify. An address identifies a contact only when exactly one
 * non-archived contact has it as an email; an address on two or more contacts never matches.
 */
export function matchContacts(db: DatabaseSync, addresses: string[]): string[] {
  const lookup = db.prepare(
    `SELECT DISTINCT cm.contact_id FROM contact_methods cm
     JOIN contacts c ON c.id = cm.contact_id
     WHERE cm.kind = 'email' AND cm.value_normalized = ? AND c.archived_at IS NULL`,
  );
  const matched = new Set<string>();
  for (const address of addresses) {
    const rows = lookup.all(address) as { contact_id: string }[];
    if (rows.length === 1) {
      matched.add(rows[0]!.contact_id);
    }
  }
  return [...matched];
}

export function loadExclusions(db: DatabaseSync, userId: string): Exclusions {
  const rows = db
    .prepare('SELECT kind, value FROM mail_exclusions WHERE user_id = ?')
    .all(userId) as { kind: string; value: string }[];
  const pick = (kind: string) =>
    new Set(rows.filter((row) => row.kind === kind).map((row) => row.value));
  return { addresses: pick('address'), domains: pick('domain') };
}

/** An excluded address, or an address on an excluded domain (or one of its subdomains). */
export function isExcluded(exclusions: Exclusions, addresses: string[]): boolean {
  return addresses.some((address) => {
    const domain = emailDomain(address);
    const onDomain = [...exclusions.domains].some(
      (excluded) => domain === excluded || domain.endsWith(`.${excluded}`),
    );
    return exclusions.addresses.has(address) || onDomain;
  });
}

/**
 * What a mailbox's owner may see of the work, for the system code that stores their mail. A user
 * who is gone or has no known role sees nothing.
 */
export function mailboxSight(db: DatabaseSync, userId: string): Sight {
  const user = db.prepare('SELECT display_name, role FROM users WHERE id = ?').get(userId) as
    { display_name: string; role: string } | undefined;
  const role = user && isRole(user.role) ? user.role : 'anonymous';
  return loadSight(db, { id: userId, name: user?.display_name ?? userId, role });
}

/**
 * The one open deal a contact is on, through deal_contacts or as primary contact; else null. Only
 * deals the `sight` can see count, so mail never links to a deal its mailbox owner cannot open. Without
 * a sight, a running command's own sight applies.
 */
export function onlyOpenDeal(
  db: DatabaseSync,
  contactId: string,
  sight: Sight | undefined = ambientSight(),
): string | null {
  const seen = (alias: string) => (sight ? `AND ${visibleSql(sight, 'deals', alias)}` : '');
  const rows = db
    .prepare(
      `SELECT d.id FROM deals d WHERE d.status = 'open' AND d.primary_contact_id = ? ${seen('d')}
       UNION
       SELECT d.id FROM deals d JOIN deal_contacts dc ON dc.deal_id = d.id
       WHERE d.status = 'open' AND dc.contact_id = ? ${seen('d')}`,
    )
    .all(contactId, contactId) as { id: string }[];
  return rows.length === 1 ? rows[0]!.id : null;
}

/** Every company the contact works at now. */
export function currentCompanies(db: DatabaseSync, contactId: string): string[] {
  const rows = db
    .prepare(
      'SELECT DISTINCT company_id FROM company_contacts WHERE contact_id = ? AND ended_on IS NULL',
    )
    .all(contactId) as { company_id: string }[];
  return rows.map((row) => row.company_id);
}

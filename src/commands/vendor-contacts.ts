import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { normalizeName } from '../domain/normalize.ts';
import { AppError } from '../errors.ts';
import type { AuditEntry } from './gateway.ts';
import { insertRow, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

export type ContactChoice = { contactId: string | null; newContactName: string | null };

export type ResolvedContact = { contactId: string | null; related: AuditEntry[] };

type VendorCompany = { company_id: string; legal_name: string };

function vendorCompany(db: DatabaseSync, vendorId: string): VendorCompany {
  const row = db
    .prepare(
      `SELECT v.company_id, c.legal_name FROM vendors v JOIN companies c ON c.id = v.company_id
       WHERE v.id = ?`,
    )
    .get(vendorId) as VendorCompany | undefined;
  if (!row) {
    throw new AppError(404, 'Vendor not found');
  }
  return row;
}

function requireLinked(db: DatabaseSync, company: VendorCompany, contactId: string): void {
  const contact = requireRow<{ archived_at: string | null }>(db, 'contacts', contactId, 'Contact');
  if (contact.archived_at) {
    throw new AppError(409, 'This contact is archived');
  }
  const linked = db
    .prepare(
      `SELECT 1 FROM company_contacts
       WHERE company_id = ? AND contact_id = ? AND ended_on IS NULL`,
    )
    .get(company.company_id, contactId);
  if (!linked) {
    throw new AppError(400, `That contact does not work at ${company.legal_name}`);
  }
}

function createContactAt(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  company: VendorCompany,
  fullName: string,
): ResolvedContact {
  const words = fullName.trim().split(/\s+/);
  const lastName = words.length > 1 ? (words.pop() ?? '') : '';
  const firstName = words.join(' ');
  const displayName = [firstName, lastName].filter(Boolean).join(' ');
  const contactId = insertRow(db, 'contacts', now, {
    first_name: firstName,
    last_name: lastName,
    display_name: displayName,
    name_normalized: normalizeName(displayName),
    owner_id: actor.role === 'banker' ? actor.id : null,
    created_by: actor.id,
  });
  const linkId = insertRow(db, 'company_contacts', now, {
    company_id: company.company_id,
    contact_id: contactId,
    role: 'other',
  });
  const created = requireRow<Row>(db, 'contacts', contactId, 'Contact');
  const link = requireRow<Row>(db, 'company_contacts', linkId, 'Role');
  return {
    contactId,
    related: [
      { recordType: 'contact', recordId: contactId, before: null, after: created },
      { recordType: 'company_contact', recordId: linkId, before: null, after: link },
    ],
  };
}

/**
 * The contact for an engagement: either an existing contact currently linked to the vendor's
 * company, or a new one created and linked there. Anyone else is refused.
 */
export function resolveVendorContact(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  vendorId: string,
  choice: ContactChoice,
): ResolvedContact {
  if (choice.contactId && choice.newContactName) {
    throw new AppError(400, 'Choose a contact or add a new one, not both');
  }
  const company = vendorCompany(db, vendorId);
  if (choice.newContactName) {
    return createContactAt(db, actor, now, company, choice.newContactName);
  }
  if (choice.contactId) {
    requireLinked(db, company, choice.contactId);
  }
  return { contactId: choice.contactId, related: [] };
}

export type VendorContactChoice = {
  vendorId: string;
  vendorName: string;
  id: string;
  name: string;
};

/** Contacts currently linked to each vendor's company, for the pickers. */
export function vendorContactChoices(db: DatabaseSync): VendorContactChoice[] {
  return db
    .prepare(
      `SELECT v.id AS vendorId, c.legal_name AS vendorName, k.id, k.display_name AS name
       FROM vendors v JOIN companies c ON c.id = v.company_id
       JOIN company_contacts cc ON cc.company_id = v.company_id AND cc.ended_on IS NULL
       JOIN contacts k ON k.id = cc.contact_id AND k.archived_at IS NULL
       GROUP BY v.id, k.id
       ORDER BY c.legal_name COLLATE NOCASE, k.name_normalized, k.id`,
    )
    .all() as VendorContactChoice[];
}

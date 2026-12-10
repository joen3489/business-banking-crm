import { activeChoices } from '../domain/choices.ts';
import type { DatabaseSync } from 'node:sqlite';
import { insertMethod } from '../commands/directory-links.ts';
import type { AuditEntry } from '../commands/gateway.ts';
import { insertRow, requireRow, updateRow } from '../commands/shared.ts';
import type { Row } from '../commands/shared.ts';
import { normalizeEmail, normalizeName } from '../domain/normalize.ts';
import { ENTITY_TYPES } from '../domain/vocab.ts';
import type { ConceptIntake } from './concept-schema.ts';

export const CONCEPT_ACTOR_ID = 'system:concept';

type Resolved = { id: string; created: boolean };

export type ConceptParties = {
  contact: Resolved;
  company: Resolved;
  referralSourceId: string | null;
  audit: AuditEntry[];
};

/** The one contact holding this email, or null when none or several do (never merged). */
function contactByEmail(db: DatabaseSync, email: string): string | null {
  const rows = db
    .prepare(
      `SELECT DISTINCT m.contact_id FROM contact_methods m JOIN contacts c ON c.id = m.contact_id
       WHERE m.kind = 'email' AND m.value_normalized = ? AND c.archived_at IS NULL`,
    )
    .all(normalizeEmail(email)) as { contact_id: string }[];
  return rows.length === 1 ? rows[0]!.contact_id : null;
}

/** The contact's only current company, or null when there is none or several. */
function onlyCompanyOf(db: DatabaseSync, contactId: string): string | null {
  const rows = db
    .prepare(
      `SELECT DISTINCT cc.company_id FROM company_contacts cc JOIN companies c ON c.id = cc.company_id
       WHERE cc.contact_id = ? AND cc.ended_on IS NULL AND c.archived_at IS NULL`,
    )
    .all(contactId) as { company_id: string }[];
  return rows.length === 1 ? rows[0]!.company_id : null;
}

function currentCompanyCount(db: DatabaseSync, contactId: string): number {
  const row = db
    .prepare('SELECT count(*) AS n FROM company_contacts WHERE contact_id = ? AND ended_on IS NULL')
    .get(contactId) as { n: number };
  return row.n;
}

const ENTITY_ALIASES: Record<string, string> = {
  limitedliabilitycompany: 'llc',
  scorp: 's_corp',
  scorporation: 's_corp',
  ccorp: 'c_corp',
  ccorporation: 'c_corp',
  corporation: 'c_corp',
  soleproprietor: 'sole_proprietor',
  soleproprietorship: 'sole_proprietor',
  llp: 'partnership',
  lp: 'partnership',
  nonprofitorganization: 'nonprofit',
};

/** The ENTITY_TYPES key for what the member wrote ("S corp", "sole proprietor"); null when none fits. */
export function entityTypeKey(text: string | null | undefined): string | null {
  const squashed = (text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const known = activeChoices(ENTITY_TYPES).find(
    ([value, label]) =>
      value.replace(/_/g, '') === squashed ||
      label.toLowerCase().replace(/[^a-z0-9]/g, '') === squashed,
  );
  return known ? known[0] : (ENTITY_ALIASES[squashed] ?? null);
}

function createCompany(db: DatabaseSync, now: string, input: ConceptIntake): string {
  const { business } = input;
  return insertRow(db, 'companies', now, {
    legal_name: business.name,
    name_normalized: normalizeName(business.name),
    entity_type: entityTypeKey(business.entityType),
    naics_code: business.naics,
    annual_revenue_cents: business.annualRevenueCents ?? null,
    employee_count: business.employees ?? null,
    created_by: CONCEPT_ACTOR_ID,
  });
}

function createContact(db: DatabaseSync, now: string, input: ConceptIntake): string {
  const { firstName, lastName, email, phone } = input.contact;
  const displayName = [firstName, lastName].filter(Boolean).join(' ');
  const id = insertRow(db, 'contacts', now, {
    first_name: firstName,
    last_name: lastName ?? '',
    display_name: displayName,
    name_normalized: normalizeName(displayName),
    created_by: CONCEPT_ACTOR_ID,
  });
  insertMethod(db, now, { id, kind: 'email', value: email });
  if (phone) {
    insertMethod(db, now, { id, kind: 'phone', value: phone });
  }
  return id;
}

function linkCompany(db: DatabaseSync, now: string, companyId: string, contactId: string): void {
  insertRow(db, 'company_contacts', now, {
    company_id: companyId,
    contact_id: contactId,
    role: 'other',
  });
}

function audit(db: DatabaseSync, type: string, table: string, id: string): AuditEntry {
  return {
    recordType: type,
    recordId: id,
    before: null,
    after: requireRow<Row>(db, table, id, type),
  };
}

/** Sets the company's first referral source when it has none; returns its audit entry. */
function defaultFirstReferral(
  db: DatabaseSync,
  now: string,
  companyId: string,
  sourceId: string | null,
): AuditEntry | null {
  const before = requireRow<Row & { first_referral_source_id: string | null }>(
    db,
    'companies',
    companyId,
    'Company',
  );
  if (!sourceId || before.first_referral_source_id) {
    return null;
  }
  updateRow(db, 'companies', companyId, now, { first_referral_source_id: sourceId });
  return {
    recordType: 'company',
    recordId: companyId,
    before,
    after: requireRow<Row>(db, 'companies', companyId, 'Company'),
  };
}

/** Links a new company or contact into the directory; returns audit entries for what was created. */
function auditCreated(
  db: DatabaseSync,
  now: string,
  ids: { contactId: string; companyId: string },
  made: { contact: boolean; company: boolean },
): AuditEntry[] {
  const entries: AuditEntry[] = [];
  if (made.contact) {
    entries.push(audit(db, 'contact', 'contacts', ids.contactId));
  }
  if (made.company) {
    entries.push(audit(db, 'company', 'companies', ids.companyId));
    if (made.contact || currentCompanyCount(db, ids.contactId) === 0) {
      linkCompany(db, now, ids.companyId, ids.contactId);
    }
  }
  return entries;
}

/** Finds or creates the contact and company a new concept deal belongs to. */
export function resolveParties(
  db: DatabaseSync,
  now: string,
  input: ConceptIntake,
): ConceptParties {
  const found = contactByEmail(db, input.contact.email);
  const contactId = found ?? createContact(db, now, input);
  const knownCompany = found ? onlyCompanyOf(db, found) : null;
  const companyId = knownCompany ?? createCompany(db, now, input);
  const made = { contact: !found, company: !knownCompany };
  const entries = auditCreated(db, now, { contactId, companyId }, made);
  const referralSourceId = sourceByKey(db)?.id ?? null;
  const first = defaultFirstReferral(db, now, companyId, referralSourceId);
  return {
    contact: { id: contactId, created: made.contact },
    company: { id: companyId, created: made.company },
    referralSourceId,
    audit: first ? [...entries, first] : entries,
  };
}

function sourceByKey(db: DatabaseSync): { id: string } | undefined {
  return db
    .prepare("SELECT id FROM referral_sources WHERE system_key = 'concept_website'")
    .get() as { id: string } | undefined;
}

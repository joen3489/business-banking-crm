import { outstandingItemsText } from '../domain/deal-requests.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED, requireVisible, visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import type { MergeValues } from '../domain/email-merge.ts';
import { normalizeEmail } from '../domain/normalize.ts';
import { currentCompanies, onlyOpenDeal } from '../mail/match.ts';
import { formatWholeDollars } from '../money.ts';
import { longDate } from './pages/record-layout.ts';

export type ComposeObject = 'contact' | 'company' | 'deal';

/** The record an email starts from, and the people, company and deal around it. */
export type ComposeContext = {
  object: ComposeObject;
  recordId: string;
  label: string;
  contactIds: string[];
  /** The contact the template's contact fields come from when no address names one. */
  defaultContactId: string | null;
  companyId: string | null;
  dealId: string | null;
};

export type ContactAddress = { address: string; name: string; contactId: string };

type DealHead = { name: string; company_id: string; primary_contact_id: string | null };

type Named = { label: string } | undefined;

function labelOf(db: DatabaseSync, sql: string, id: string, noun: string): string {
  const row = db.prepare(sql).get(id) as Named;
  if (!row) {
    throw new AppError(404, `${noun} not found`);
  }
  return row.label;
}

function currentContacts(db: DatabaseSync, companyId: string): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT cc.contact_id AS id FROM company_contacts cc
       JOIN contacts c ON c.id = cc.contact_id
       WHERE cc.company_id = ? AND cc.ended_on IS NULL AND c.archived_at IS NULL
       ORDER BY c.display_name COLLATE NOCASE`,
    )
    .all(companyId) as { id: string }[];
  return rows.map((row) => row.id);
}

/** The company's first current person with an email address, oldest role first. */
export function companyPrimaryContact(db: DatabaseSync, companyId: string): string | null {
  const row = db
    .prepare(
      `SELECT cc.contact_id AS id FROM company_contacts cc
       JOIN contacts c ON c.id = cc.contact_id
       WHERE cc.company_id = ? AND cc.ended_on IS NULL AND c.archived_at IS NULL
         AND EXISTS (SELECT 1 FROM contact_methods m WHERE m.contact_id = c.id AND m.kind = 'email')
       ORDER BY cc.created_at, cc.id LIMIT 1`,
    )
    .get(companyId) as { id: string } | undefined;
  return row?.id ?? null;
}

function onlyOpenDealOfCompany(db: DatabaseSync, companyId: string, sight: Sight): string | null {
  const rows = db
    .prepare(
      `SELECT d.id FROM deals d
       WHERE d.company_id = ? AND d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .all(companyId) as { id: string }[];
  return rows.length === 1 ? rows[0]!.id : null;
}

function contactContext(db: DatabaseSync, id: string, sight: Sight): ComposeContext {
  const label = labelOf(
    db,
    'SELECT display_name AS label FROM contacts WHERE id = ?',
    id,
    'Contact',
  );
  const companies = currentCompanies(db, id);
  return {
    object: 'contact',
    recordId: id,
    label,
    contactIds: [id],
    defaultContactId: id,
    companyId: companies.length === 1 ? companies[0]! : null,
    dealId: onlyOpenDeal(db, id, sight),
  };
}

function companyContext(db: DatabaseSync, id: string, sight: Sight): ComposeContext {
  const label = labelOf(
    db,
    'SELECT legal_name AS label FROM companies WHERE id = ?',
    id,
    'Company',
  );
  return {
    object: 'company',
    recordId: id,
    label,
    contactIds: currentContacts(db, id),
    defaultContactId: null,
    companyId: id,
    dealId: onlyOpenDealOfCompany(db, id, sight),
  };
}

function dealContext(db: DatabaseSync, id: string, sight: Sight): ComposeContext {
  const deal = requireVisible<DealHead>(db, sight, 'deals', id, 'Deal');
  const linked = db
    .prepare(`SELECT ${SIGHT_CHECKED} contact_id AS id FROM deal_contacts WHERE deal_id = ?`)
    .all(id) as { id: string }[];
  const ids = [
    deal.primary_contact_id,
    ...linked.map((row) => row.id),
    ...currentContacts(db, deal.company_id),
  ].filter((value): value is string => Boolean(value));
  return {
    object: 'deal',
    recordId: id,
    label: deal.name,
    contactIds: [...new Set(ids)],
    defaultContactId: deal.primary_contact_id,
    companyId: deal.company_id,
    dealId: id,
  };
}

/** Only deals the `sight` can see count as the record or as the one open deal. */
export function loadComposeContext(
  db: DatabaseSync,
  object: ComposeObject,
  recordId: string,
  sight: Sight,
): ComposeContext {
  if (object === 'contact') {
    return contactContext(db, recordId, sight);
  }
  return object === 'company'
    ? companyContext(db, recordId, sight)
    : dealContext(db, recordId, sight);
}

/** The email addresses of the contacts, primary first, one row per address and contact. */
export function contactAddresses(db: DatabaseSync, contactIds: string[]): ContactAddress[] {
  const lookup = db.prepare(
    `SELECT cm.value_normalized AS address, c.display_name AS name, c.id AS contactId
     FROM contact_methods cm JOIN contacts c ON c.id = cm.contact_id
     WHERE cm.kind = 'email' AND cm.contact_id = ? AND c.archived_at IS NULL
     ORDER BY cm.is_primary DESC, cm.value_normalized`,
  );
  return contactIds.flatMap((id) => lookup.all(id) as ContactAddress[]);
}

/** The contact an address belongs to, preferring the contacts of this email; null when unknown or shared. */
export function contactOfAddress(
  db: DatabaseSync,
  address: string,
  preferred: string[],
): string | null {
  const rows = db
    .prepare(
      `SELECT DISTINCT cm.contact_id AS id FROM contact_methods cm
       JOIN contacts c ON c.id = cm.contact_id
       WHERE cm.kind = 'email' AND cm.value_normalized = ? AND c.archived_at IS NULL`,
    )
    .all(normalizeEmail(address)) as { id: string }[];
  const near = rows.filter((row) => preferred.includes(row.id));
  const pool = near.length > 0 ? near : rows;
  return pool.length === 1 ? pool[0]!.id : null;
}

function contactNames(db: DatabaseSync, id: string | null) {
  const row = id
    ? (db
        .prepare('SELECT first_name, last_name, display_name FROM contacts WHERE id = ?')
        .get(id) as { first_name: string; last_name: string; display_name: string } | undefined)
    : undefined;
  return {
    first: row?.first_name || null,
    last: row?.last_name || null,
    full: row?.display_name ?? null,
  };
}

function dealFacts(db: DatabaseSync, dealId: string | null) {
  const row = dealId
    ? (db
        .prepare(`SELECT ${SIGHT_CHECKED} name, amount_cents FROM deals WHERE id = ?`)
        .get(dealId) as { name: string; amount_cents: number | null } | undefined)
    : undefined;
  return {
    name: row?.name ?? null,
    amount: row?.amount_cents == null ? null : formatWholeDollars(row.amount_cents),
  };
}

/** The value of every merge field for this email; null where the record has nothing to give. */
export function mergeValues(
  db: DatabaseSync,
  context: ComposeContext,
  actor: Actor,
  contactId: string | null,
  today: string,
): MergeValues {
  const person = contactNames(db, contactId ?? context.defaultContactId);
  const deal = dealFacts(db, context.dealId);
  const company = context.companyId
    ? (db
        .prepare('SELECT legal_name AS label FROM companies WHERE id = ?')
        .get(context.companyId) as Named)
    : undefined;
  const banker = db.prepare('SELECT display_name, email FROM users WHERE id = ?').get(actor.id) as
    { display_name: string; email: string } | undefined;
  return {
    'contact.first_name': person.first,
    'contact.last_name': person.last,
    'contact.full_name': person.full,
    'company.name': company?.label ?? null,
    'deal.name': deal.name,
    'deal.amount': deal.amount,
    'deal.outstanding_items': outstandingItemsText(db, context.dealId),
    'banker.name': banker?.display_name ?? actor.name,
    'banker.email': banker?.email ?? null,
    today: longDate(today),
  };
}

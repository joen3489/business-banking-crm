import type { DatabaseSync } from 'node:sqlite';
import { addDays } from '../domain/key-dates.ts';
import { normalizeEmail, normalizeName, normalizePhone } from '../domain/normalize.ts';
import { websiteDomain } from '../domain/card-types.ts';
import type { KnownCompany } from '../domain/card-types.ts';
import { loadHolidays, addBusinessDays } from '../sequences/schedule.ts';

/** How many business days after a card is saved its follow-up falls due. */
const FOLLOW_UP_BUSINESS_DAYS = 2;
const RECENT_DAYS = 60;
const MIN_PHONE_DIGITS = 7;

export type EventChoice = { id: string; name: string; heldOn: string };

export function followUpDate(db: DatabaseSync, today: string): string {
  return addBusinessDays(today, FOLLOW_UP_BUSINESS_DAYS, loadHolidays(db));
}

type CompanyRow = { id: string; name: string; website: string | null; domains: string | null };

/** Every active company with the domains its website and its people's emails use. */
export function knownCompanies(db: DatabaseSync): KnownCompany[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.legal_name AS name, c.website,
         group_concat(DISTINCT substr(m.value_normalized, instr(m.value_normalized, '@') + 1)) AS domains
       FROM companies c
       LEFT JOIN company_contacts cc ON cc.company_id = c.id AND cc.ended_on IS NULL
       LEFT JOIN contact_methods m ON m.contact_id = cc.contact_id AND m.kind = 'email'
       WHERE c.archived_at IS NULL GROUP BY c.id ORDER BY c.legal_name COLLATE NOCASE, c.id`,
    )
    .all() as CompanyRow[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    domains: [websiteDomain(row.website ?? ''), ...(row.domains ?? '').split(',')].filter(Boolean),
  }));
}

/** Events not archived: the last 60 days (and any later) newest first, then the rest by name. */
export function eventChoices(db: DatabaseSync, today: string): EventChoice[] {
  const rows = db
    .prepare(
      `SELECT id, name, held_on AS heldOn FROM events WHERE archived_at IS NULL
       ORDER BY held_on >= ? DESC,
         CASE WHEN held_on >= ? THEN held_on END DESC, name COLLATE NOCASE, held_on DESC, id`,
    )
    .all(addDays(today, -RECENT_DAYS), addDays(today, -RECENT_DAYS)) as EventChoice[];
  return rows;
}

export type Probe = {
  emails: string[];
  phones: string[];
  firstName: string;
  lastName: string;
  companyId: string | null;
};
export type Match = { id: string; name: string; company: string; reasons: string[] };

type Found = { id: string; name: string };

function marks(values: string[]): string {
  return values.map(() => '?').join(', ');
}

function byMethod(db: DatabaseSync, kind: 'email' | 'phone', values: string[]): Found[] {
  if (values.length === 0) {
    return [];
  }
  return db
    .prepare(
      `SELECT DISTINCT c.id, c.display_name AS name FROM contact_methods m
       JOIN contacts c ON c.id = m.contact_id
       WHERE m.kind = ? AND m.value_normalized IN (${marks(values)}) AND c.archived_at IS NULL`,
    )
    .all(kind, ...values) as Found[];
}

function byNameAtCompany(db: DatabaseSync, probe: Probe): Found[] {
  const name = normalizeName(`${probe.firstName} ${probe.lastName}`);
  if (!probe.companyId || name === '') {
    return [];
  }
  return db
    .prepare(
      `SELECT c.id, c.display_name AS name FROM contacts c
       WHERE c.name_normalized = ? AND c.archived_at IS NULL AND EXISTS (
         SELECT 1 FROM company_contacts cc
         WHERE cc.contact_id = c.id AND cc.company_id = ? AND cc.ended_on IS NULL)`,
    )
    .all(name, probe.companyId) as Found[];
}

function companiesOf(db: DatabaseSync, contactId: string): string {
  const rows = db
    .prepare(
      `SELECT co.legal_name AS name FROM company_contacts cc JOIN companies co ON co.id = cc.company_id
       WHERE cc.contact_id = ? AND cc.ended_on IS NULL ORDER BY co.legal_name COLLATE NOCASE`,
    )
    .all(contactId) as { name: string }[];
  return rows.map((row) => row.name).join(', ');
}

/**
 * Existing contacts a card may be about: the same email, the same phone, or the same name at the
 * company. They are only offered; the banker chooses, and nothing is merged.
 */
export function contactMatches(db: DatabaseSync, probe: Probe): Match[] {
  const phones = probe.phones
    .map(normalizePhone)
    .filter((phone) => phone.length >= MIN_PHONE_DIGITS);
  const groups: [string, Found[]][] = [
    ['Same email', byMethod(db, 'email', probe.emails.map(normalizeEmail))],
    ['Same phone', byMethod(db, 'phone', phones)],
    ['Same name at this company', byNameAtCompany(db, probe)],
  ];
  const matches = new Map<string, Match>();
  for (const [reason, found] of groups) {
    for (const person of found) {
      const match = matches.get(person.id) ?? {
        id: person.id,
        name: person.name,
        company: companiesOf(db, person.id),
        reasons: [],
      };
      match.reasons.push(reason);
      matches.set(person.id, match);
    }
  }
  return [...matches.values()];
}

/** The contact an exact email match points at; the review page chooses it by default. */
export function emailMatchId(matches: Match[]): string {
  return matches.find((match) => match.reasons.includes('Same email'))?.id ?? '';
}

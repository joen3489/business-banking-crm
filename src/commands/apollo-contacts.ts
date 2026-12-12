import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isEmail, normalizeEmail, normalizeName } from '../domain/normalize.ts';
import { insertMethod } from './directory-links.ts';
import type { AuditEntry } from './gateway.ts';
import { insertRow, reload } from './shared.ts';

export type FoundPerson = {
  apolloId: string;
  firstName: string;
  lastName: string;
  title: string;
  email: string | null;
  linkedinUrl: string;
  city: string;
  state: string;
};

export type PeopleContext = {
  lookupId: string;
  companyId: string;
  startedBy: string;
  batchId: string | null;
  now: string;
};

export type Placed =
  | { kind: 'created'; entry: AuditEntry }
  | { kind: 'noted' }
  | { kind: 'known' }
  | { kind: 'unnamed' };

/** The role at the company a title suggests; anything unclear is a plain employee. */
export function roleOfTitle(title: string): string {
  const rules: [RegExp, string][] = [
    [/\b(owner|founder)\b/i, 'owner'],
    [/\b(cfo|chief financial)\b/i, 'cfo'],
    [/\bcontroller\b/i, 'controller'],
    [/\b(ceo|president|chief|vp|vice president|partner|director|head)\b/i, 'officer'],
  ];
  return rules.find(([pattern]) => pattern.test(title))?.[1] ?? 'employee';
}

function existingByEmail(db: DatabaseSync, email: string): string | null {
  const row = db
    .prepare(
      `SELECT c.id FROM contact_methods m JOIN contacts c ON c.id = m.contact_id
       WHERE m.kind = 'email' AND m.value_normalized = ?
       ORDER BY c.archived_at IS NOT NULL, c.created_at, c.id LIMIT 1`,
    )
    .get(normalizeEmail(email)) as { id: string } | undefined;
  return row?.id ?? null;
}

function existingByApolloId(db: DatabaseSync, apolloId: string): string | null {
  const row = db
    .prepare(
      `SELECT id FROM contacts WHERE apollo_person_id = ?
       ORDER BY archived_at IS NOT NULL, created_at, id LIMIT 1`,
    )
    .get(apolloId) as { id: string } | undefined;
  return row?.id ?? null;
}

/** Whether the held contact is one an earlier Apollo lookup made at this same company. */
function isApolloFoundHere(db: DatabaseSync, contactId: string, companyId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM contacts c JOIN company_contacts l ON l.contact_id = c.id
       WHERE c.id = ? AND c.found_by = 'apollo' AND l.company_id = ?`,
    )
    .get(contactId, companyId);
  return row !== undefined;
}

/** Notes that Apollo found someone already in the CRM. Nothing is created and nothing is merged. */
export function noteMatch(
  db: DatabaseSync,
  at: PeopleContext,
  contactId: string,
  found: { apolloId: string; name: string; title: string; reason: 'email' | 'apollo_id' },
): void {
  db.prepare(
    `INSERT OR IGNORE INTO contact_possible_matches
       (id, contact_id, lookup_id, company_id, apollo_person_id, found_name, found_title, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    contactId,
    at.lookupId,
    at.companyId,
    found.apolloId,
    found.name,
    found.title,
    found.reason,
    at.now,
  );
}

/**
 * A person Apollo found again at a company where a contact already carries that Apollo person id.
 * A contact an earlier lookup made at this company is no match worth a note; any other holder gets one.
 */
export function noteKnownPerson(
  db: DatabaseSync,
  at: PeopleContext,
  known: { id: string; title: string },
): 'noted' | 'known' | 'none' {
  const contactId = existingByApolloId(db, known.id);
  if (!contactId) {
    return 'none';
  }
  if (isApolloFoundHere(db, contactId, at.companyId)) {
    return 'known';
  }
  noteMatch(db, at, contactId, {
    apolloId: known.id,
    name: '',
    title: known.title,
    reason: 'apollo_id',
  });
  return 'noted';
}

function storeSource(db: DatabaseSync, at: PeopleContext, person: FoundPerson): string | null {
  if (!at.batchId) {
    return null;
  }
  const payload = JSON.stringify({ lookupId: at.lookupId, ...person });
  const sha = createHash('sha256').update(payload).digest('hex');
  const id = randomUUID();
  db.prepare(
    `INSERT INTO source_records
       (id, batch_id, source_system, source_file, source_locator, source_key, raw_sha256, payload,
        record_type, record_id, created_at)
     VALUES (?, ?, 'enrichment:apollo', 'people lookup', '', ?, ?, ?, 'contact', '', ?)`,
  ).run(id, at.batchId, `person:${person.apolloId}`, sha, payload, at.now);
  return id;
}

function createContact(db: DatabaseSync, at: PeopleContext, person: FoundPerson): AuditEntry {
  const displayName = [person.firstName, person.lastName].filter(Boolean).join(' ');
  const source = storeSource(db, at, person);
  const id = insertRow(db, 'contacts', at.now, {
    first_name: person.firstName,
    last_name: person.lastName,
    display_name: displayName,
    name_normalized: normalizeName(displayName),
    title: person.title || null,
    created_by: at.startedBy,
    found_by: 'apollo',
    found_by_user: at.startedBy,
    found_lookup_id: at.lookupId,
    apollo_person_id: person.apolloId,
    linkedin_url: person.linkedinUrl || null,
    city: person.city || null,
    state: person.state || null,
    source_record_id: source,
  });
  if (source) {
    db.prepare("UPDATE source_records SET record_id = ? WHERE id = ? AND record_id = ''").run(
      id,
      source,
    );
  }
  if (person.email) {
    insertMethod(db, at.now, { id, kind: 'email', value: person.email });
  }
  insertRow(db, 'company_contacts', at.now, {
    company_id: at.companyId,
    contact_id: id,
    role: roleOfTitle(person.title),
  });
  return reload(db, 'contacts', 'contact', id, null);
}

/**
 * Puts one matched person in the CRM: a new contact linked to the company, or, when a contact
 * (archived or not) already has the same work email or Apollo person id, a "Possible match" note on
 * that contact and nothing created. The same name alone never blocks and never merges.
 */
export function placePerson(db: DatabaseSync, at: PeopleContext, input: FoundPerson): Placed {
  const person = { ...input, email: input.email && isEmail(input.email) ? input.email : null };
  if (!person.firstName && !person.lastName) {
    return { kind: 'unnamed' };
  }
  const name = [person.firstName, person.lastName].filter(Boolean).join(' ');
  const byId = existingByApolloId(db, person.apolloId);
  const byEmail = person.email ? existingByEmail(db, person.email) : null;
  const held = byId ?? byEmail;
  if (!held) {
    return { kind: 'created', entry: createContact(db, at, person) };
  }
  if (isApolloFoundHere(db, held, at.companyId)) {
    return { kind: 'known' };
  }
  const reason = byId ? 'apollo_id' : 'email';
  noteMatch(db, at, held, { apolloId: person.apolloId, name, title: person.title, reason });
  return { kind: 'noted' };
}

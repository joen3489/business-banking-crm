import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { noteKnownPerson, placePerson } from './apollo-contacts.ts';
import type { FoundPerson, PeopleContext } from './apollo-contacts.ts';
import { finishLookup, startBatch } from './enrichment.ts';
import type { LookupRow } from './enrichment.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, idField, requireRow } from './shared.ts';

const personSchema = z.strictObject({
  apolloId: z.string().min(1).max(100),
  firstName: z.string().max(80),
  lastName: z.string().max(80),
  title: z.string().max(120),
  email: z.string().max(200).nullable(),
  linkedinUrl: z.string().max(300),
  city: z.string().max(100),
  state: z.string().max(40),
});

function pendingPeopleLookup(db: DatabaseSync, lookupId: string): LookupRow {
  const lookup = requireRow<LookupRow>(db, 'enrichment_lookups', lookupId, 'Lookup');
  if (lookup.outcome !== 'pending' || lookup.people !== 1 || lookup.company_id === null) {
    throw new AppError(409, 'That lookup has finished');
  }
  return lookup;
}

/**
 * Writes what an Apollo people lookup is about to send: the organization id first, then the ids of
 * the people chosen to be matched, so the log shows both before the calls are made.
 */
export const enrichmentPlanPeople = defineCommand({
  schema: z.strictObject({
    lookupId: idField,
    organizationId: z.string().min(1).max(100),
    personIds: z.array(z.string().min(1).max(100)).max(10).default([]),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input }) => {
    const lookup = pendingPeopleLookup(db, input.lookupId);
    const sent: Record<string, string> = { organization_id: input.organizationId };
    if (input.personIds.length > 0) {
      sent.person_ids = input.personIds.join(', ');
    }
    db.prepare('UPDATE enrichment_lookups SET sent_json = ? WHERE id = ?').run(
      JSON.stringify(sent),
      lookup.id,
    );
    return {
      recordType: 'enrichment_lookup',
      recordId: lookup.id,
      before: null,
      after: { sent },
      result: { id: lookup.id, version: 1 },
    };
  },
});

function countNote(created: number, noted: number, unnamed: number): string {
  const parts = [
    created ? `${created} new ${created === 1 ? 'contact' : 'contacts'}` : '',
    noted ? `${noted} already in the CRM (a Possible match was noted, nothing merged)` : '',
    unnamed ? `${unnamed} without a name, not kept` : '',
  ].filter(Boolean);
  return parts.length > 0 ? ` ${parts.join('; ')}.` : '';
}

/**
 * Writes the result of an Apollo people lookup: a contact for each matched person, linked to the
 * company and marked "Found by Apollo, not yet met", or a Possible match note where the CRM
 * already has that work email or Apollo person; then the units used and the log row's outcome.
 */
export const enrichmentApplyPeople = defineCommand({
  schema: z.strictObject({
    lookupId: idField,
    outcome: z.enum(['ok', 'no_match', 'error', 'rate_limited']),
    message: z.string().max(400),
    code: z.string().max(60).nullable(),
    retryAfterSeconds: z.number().int().min(0).max(86_400).nullable(),
    units: z.number().int().min(0).max(10),
    people: z.array(personSchema).max(10),
    known: z.array(z.strictObject({ id: z.string().max(100), title: z.string().max(120) })).max(10),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const lookup = pendingPeopleLookup(db, input.lookupId);
    const batchId = input.people.length > 0 ? startBatch(db, lookup, now) : null;
    const at: PeopleContext = {
      lookupId: lookup.id,
      companyId: lookup.company_id ?? '',
      startedBy: lookup.started_by,
      batchId,
      now,
    };
    const placed = input.people.map((person: FoundPerson) => placePerson(db, at, person));
    const created = placed.flatMap((item) => (item.kind === 'created' ? [item.entry] : []));
    const noted =
      placed.filter((item) => item.kind === 'noted').length +
      input.known.filter((person) => noteKnownPerson(db, at, person)).length;
    const unnamed = placed.filter((item) => item.kind === 'unnamed').length;
    const message = `${input.message}${countNote(created.length, noted, unnamed)}`;
    finishLookup(db, lookup, { ...input, message }, batchId, now);
    return outcomeOf(lookup.id, input.units, created, noted);
  },
});

function outcomeOf(id: string, units: number, created: AuditEntry[], noted: number) {
  return {
    recordType: 'enrichment_lookup',
    recordId: id,
    before: { outcome: 'pending' },
    after: { outcome: 'finished', units, created: created.length, possibleMatches: noted },
    result: { id, version: 1, created: created.length, possibleMatches: noted },
    related: created,
  };
}

export const enrichmentPeopleCommands: CommandRegistry = {
  'enrichment.planPeople': enrichmentPlanPeople,
  'enrichment.applyPeople': enrichmentApplyPeople,
};

import type { DatabaseSync } from 'node:sqlite';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { INTERNAL, failure, send } from './call.ts';
import type { Failed } from './call.ts';
import type { EnrichmentRuntime } from './config.ts';
import { choosePeople } from './people-rank.ts';
import { apolloOrganizationId } from './query.ts';
import type { PeopleLookup, PersonFound, PersonHit } from './types.ts';

export type PeopleSummary = { outcome: string; message: string };
type Context = { lookupId: string; companyId: string; paused: boolean };

type Applied = {
  lookupId: string;
  outcome: 'ok' | 'no_match' | 'error' | 'rate_limited';
  message: string;
  code: string | null;
  retryAfterSeconds: number | null;
  units: number;
  people: PersonFound[];
  known: { id: string; title: string }[];
};

/** Vendor text that looks like an account, routing or Social Security number is dropped. */
export function screenPerson(person: PersonFound): { person: PersonFound; dropped: number } {
  let dropped = 0;
  const clean = (value: string): string => {
    if (value && sensitiveReason(value)) {
      dropped += 1;
      return '';
    }
    return value;
  };
  const screened: PersonFound = {
    ...person,
    firstName: clean(person.firstName),
    lastName: clean(person.lastName),
    title: clean(person.title),
    email: person.email ? clean(person.email) || null : null,
    linkedinUrl: clean(person.linkedinUrl),
    city: clean(person.city),
    state: clean(person.state),
  };
  return { person: screened, dropped };
}

function knownPersonIds(db: DatabaseSync, hits: PersonHit[]): Set<string> {
  const lookup = db.prepare(
    'SELECT 1 FROM contacts WHERE apollo_person_id = ? AND archived_at IS NULL LIMIT 1',
  );
  return new Set(hits.filter((hit) => lookup.get(hit.id) !== undefined).map((hit) => hit.id));
}

function plan(db: DatabaseSync, lookupId: string, organizationId: string, personIds: string[]) {
  send(db, ENRICHMENT_ACTOR, 'enrichment.planPeople', { lookupId, organizationId, personIds });
}

function finish(db: DatabaseSync, applied: Applied): PeopleSummary {
  try {
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyPeople', applied);
    return { outcome: applied.outcome, message: applied.message };
  } catch (error) {
    console.error('Enrichment write failed:', error instanceof Error ? error.name : 'unknown');
    const failed = { ...applied, outcome: 'error' as const, message: INTERNAL, people: [] };
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyPeople', { ...failed, code: null, known: [] });
    return { outcome: 'error', message: INTERNAL };
  }
}

const EMPTY = { code: null, retryAfterSeconds: null, units: 0, people: [], known: [] };

type Matched = { people: PersonFound[]; units: number; dropped: number; stop: Failed | null };

/** One match for each chosen person, one after another; a refusal or rate limit stops the rest. */
async function matchAll(client: PeopleLookup, ids: string[]): Promise<Matched> {
  const result: Matched = { people: [], units: 0, dropped: 0, stop: null };
  for (const id of ids) {
    try {
      const found = await client.match(id);
      result.units += found.units;
      if (found.person) {
        const { person, dropped } = screenPerson(found.person);
        result.people.push(person);
        result.dropped += dropped;
      }
    } catch (error) {
      result.stop = failure(error);
      break;
    }
  }
  return result;
}

function summaryMessage(found: number, matched: Matched, wanted: number): string {
  const note = matched.dropped
    ? ` ${matched.dropped} values not kept because they looked like an account or Social Security number.`
    : '';
  return `Apollo found ${found} people; matched ${matched.people.length} of ${wanted}.${note}`;
}

type Found = { hits: PersonHit[]; toMatch: PersonHit[]; known: PersonHit[]; matched: Matched };

/** What the lookup brought back, as the finished log row will tell it. */
function appliedOf(base: Applied, found: Found): Applied {
  const { hits, toMatch, known, matched } = found;
  const stop = matched.stop;
  const empty = matched.people.length === 0 && known.length === 0;
  const none = 'Apollo found no decision-makers at this company.';
  return {
    ...base,
    ...stop,
    outcome: stop?.outcome ?? (empty ? 'no_match' : 'ok'),
    message:
      stop?.message ??
      (hits.length === 0 ? none : summaryMessage(hits.length, matched, toMatch.length)),
    units: matched.units,
    people: matched.people,
    known: known.map((hit) => ({ id: hit.id, title: hit.title })),
  };
}

/** The search, then the plan written to the log, then one match for each chosen person. */
async function searchAndMatch(
  db: DatabaseSync,
  client: PeopleLookup,
  lookupId: string,
  organizationId: string,
): Promise<Found> {
  const hits = await client.search(organizationId);
  const chosen = choosePeople(hits);
  const known = knownPersonIds(db, chosen);
  const toMatch = chosen.filter((hit) => !known.has(hit.id));
  plan(
    db,
    lookupId,
    organizationId,
    toMatch.map((hit) => hit.id),
  );
  const matched = await matchAll(
    client,
    toMatch.map((hit) => hit.id),
  );
  return { hits, toMatch, known: chosen.filter((hit) => known.has(hit.id)), matched };
}

/**
 * Looks up the people Apollo has at a company that an earlier company lookup identified: a free
 * search by organization id, then one match by person id for each of at most 10 chosen people. Only
 * the organization id and the person ids are sent. Each match is a unit, reserved up front; the
 * unused reserve is given back when the lookup finishes. The people are written by an internal
 * command, which creates the contacts.
 */
export async function lookupPeople(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  ctx: Context,
): Promise<PeopleSummary> {
  const client = runtime.providers.apollo.client?.people;
  const base: Applied = { ...EMPTY, lookupId: ctx.lookupId, outcome: 'error', message: '' };
  const organizationId = apolloOrganizationId(db, ctx.companyId);
  if (ctx.paused) {
    const message = "Apollo's rate limit was reached; try again later";
    return finish(db, { ...base, outcome: 'rate_limited', message });
  }
  if (!client) {
    return finish(db, { ...base, message: 'That provider is not turned on.' });
  }
  if (!organizationId) {
    const message = 'Apollo has no organization for this company, so no people were looked up.';
    return finish(db, { ...base, outcome: 'no_match', message });
  }
  try {
    plan(db, ctx.lookupId, organizationId, []);
    return finish(
      db,
      appliedOf(base, await searchAndMatch(db, client, ctx.lookupId, organizationId)),
    );
  } catch (error) {
    return finish(db, { ...base, ...failure(error) });
  }
}

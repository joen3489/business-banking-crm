import type { DatabaseSync } from 'node:sqlite';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { INTERNAL, failure, isPendingRow, send, stopping } from './call.ts';
import type { Failed } from './call.ts';
import type { EnrichmentRuntime } from './config.ts';
import { choosePeople } from './people-rank.ts';
import { linkedinOf, workEmailOf } from './person-values.ts';
import { apolloOrganizationId, companyQuery } from './query.ts';
import type { PeopleLookup, PersonFound, PersonHit } from './types.ts';

export type PeopleSummary = { outcome: string; message: string; paused: boolean };
/** Why the company lookup before this one left Apollo paused, when it did. */
export type Paused = { outcome: 'rate_limited' | 'error'; message: string };
type Context = { lookupId: string; companyId: string; paused: Paused | null };
const DEFAULT_PAUSE_MS = 1000;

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

/**
 * What is kept of one matched person. A value that looks like an account, routing or Social Security
 * number is dropped and counted in `dropped`. A free-mail address, an email at another company's
 * domain and a LinkedIn link that is not https on linkedin.com are dropped and counted in `unfit`.
 */
export function screenPerson(
  person: PersonFound,
  companyDomain: string | null = null,
): { person: PersonFound; dropped: number; unfit: number } {
  let dropped = 0;
  const clean = (value: string): string => {
    if (value && sensitiveReason(value)) {
      dropped += 1;
      return '';
    }
    return value;
  };
  const email = workEmailOf(person.email, companyDomain);
  const link = linkedinOf(person.linkedinUrl);
  const unfit =
    Number(person.email !== null && email === null) +
    Number(person.linkedinUrl !== '' && link === '');
  const screened: PersonFound = {
    ...person,
    firstName: clean(person.firstName),
    lastName: clean(person.lastName),
    title: clean(person.title),
    email: email ? clean(email) || null : null,
    linkedinUrl: clean(link),
    city: clean(person.city),
    state: clean(person.state),
  };
  return { person: screened, dropped, unfit };
}

/** The Apollo person ids the CRM already holds a contact for, archived or not: no match, no credit. */
function knownPersonIds(db: DatabaseSync, hits: PersonHit[]): Set<string> {
  const lookup = db.prepare('SELECT 1 FROM contacts WHERE apollo_person_id = ? LIMIT 1');
  return new Set(hits.filter((hit) => lookup.get(hit.id) !== undefined).map((hit) => hit.id));
}

function plan(db: DatabaseSync, lookupId: string, organizationId: string, personIds: string[]) {
  send(db, ENRICHMENT_ACTOR, 'enrichment.planPeople', { lookupId, organizationId, personIds });
}

/**
 * Writes the lookup's result. If the write fails the lookup ends as an error with the units charged;
 * if the row has already ended (the lookup was abandoned while it ran) nothing more is written and
 * nothing is thrown: the units already charged were counted when it was ended.
 */
function finish(db: DatabaseSync, applied: Applied): PeopleSummary {
  const paused = applied.retryAfterSeconds !== null;
  try {
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyPeople', applied);
    return { outcome: applied.outcome, message: applied.message, paused };
  } catch (error) {
    console.error('Enrichment write failed:', error instanceof Error ? error.name : 'unknown');
    if (!isPendingRow(db, applied.lookupId)) {
      return { outcome: 'error', message: INTERNAL, paused };
    }
    const failed = { ...applied, outcome: 'error' as const, message: INTERNAL, people: [] };
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyPeople', { ...failed, code: null, known: [] });
    return { outcome: 'error', message: INTERNAL, paused };
  }
}

const EMPTY = { code: null, retryAfterSeconds: null, units: 0, people: [], known: [] };

type Matched = {
  people: PersonFound[];
  units: number;
  dropped: number;
  unfit: number;
  stop: Failed | null;
};
type MatchPlan = { lookupId: string; ids: string[]; domain: string | null; pauseMs: number };

function wait(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/** Writes the units charged so far to the pending row; false once the lookup was ended meanwhile. */
function keepUnits(db: DatabaseSync, lookupId: string, units: number): boolean {
  try {
    send(db, ENRICHMENT_ACTOR, 'enrichment.recordPeopleUnits', { lookupId, units });
    return true;
  } catch {
    return false;
  }
}

/**
 * One match for each chosen person, one after another with a pause between them; a refusal or rate
 * limit stops the rest. Each match's unit is written to the lookup's row as it returns, and the
 * matching ends if the lookup was ended or the server is shutting down.
 */
async function matchAll(db: DatabaseSync, client: PeopleLookup, plan: MatchPlan): Promise<Matched> {
  const result: Matched = { people: [], units: 0, dropped: 0, unfit: 0, stop: null };
  for (const [position, id] of plan.ids.entries()) {
    if (stopping()) {
      break;
    }
    if (position > 0) {
      await wait(plan.pauseMs);
    }
    try {
      const found = await client.match(id);
      result.units += found.units;
      if (found.person) {
        const { person, dropped, unfit } = screenPerson(found.person, plan.domain);
        result.people.push(person);
        result.dropped += dropped;
        result.unfit += unfit;
      }
      if (found.units > 0 && !keepUnits(db, plan.lookupId, result.units)) {
        break;
      }
    } catch (error) {
      result.stop = failure(error);
      break;
    }
  }
  return result;
}

function summaryMessage(found: number, matched: Matched, wanted: number): string {
  const sensitive = matched.dropped
    ? ` ${matched.dropped} values not kept because they looked like an account or Social Security number.`
    : '';
  const unfit = matched.unfit
    ? ` ${matched.unfit} not kept because they were a personal email, another company's email or not a LinkedIn link.`
    : '';
  const note = `${sensitive}${unfit}`;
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
    known: known.map((hit) => ({
      id: hit.id,
      title: sensitiveReason(hit.title) ? '' : hit.title,
    })),
  };
}

/** The search, then the plan written to the log, then one match for each chosen person. */
async function searchAndMatch(
  db: DatabaseSync,
  client: PeopleLookup,
  ctx: Context & { organizationId: string; pauseMs: number },
): Promise<Found> {
  const hits = await client.search(ctx.organizationId);
  const chosen = choosePeople(hits);
  const known = knownPersonIds(db, chosen);
  const toMatch = chosen.filter((hit) => !known.has(hit.id));
  const ids = toMatch.map((hit) => hit.id);
  plan(db, ctx.lookupId, ctx.organizationId, ids);
  const domain = companyQuery(db, ctx.companyId).domain;
  const matched = await matchAll(db, client, {
    lookupId: ctx.lookupId,
    ids,
    domain,
    pauseMs: ctx.pauseMs,
  });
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
    return finish(db, { ...base, ...ctx.paused });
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
    const pauseMs = (runtime.pauseMs ?? DEFAULT_PAUSE_MS) / 4;
    const found = await searchAndMatch(db, client, { ...ctx, organizationId, pauseMs });
    return finish(db, appliedOf(base, found));
  } catch (error) {
    return finish(db, { ...base, ...failure(error) });
  }
}

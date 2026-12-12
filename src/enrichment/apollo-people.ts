import { failure } from './apollo-errors.ts';
import type { ApolloConfig } from './apollo.ts';
import { postJson } from './http.ts';
import type { Reply } from './http.ts';
import type { PeopleLookup, PersonFound, PersonHit } from './types.ts';

const SEARCH_PATH = '/api/v1/mixed_people/api_search';
const MATCH_PATH = '/api/v1/people/match';
const WHO = 'Apollo';
const PER_PAGE = '25';

/** The decision-maker seniorities a search asks for. Fixed text: nothing about the company. */
export const SENIORITIES = ['owner', 'founder', 'c_suite', 'partner', 'vp', 'head', 'director'];
/** Finance titles are searched for beside the seniorities. */
export const FINANCE_TITLES = ['CFO', 'controller', 'treasurer', 'finance director'];

type Json = Record<string, unknown>;

function text(value: unknown, limit = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function objects(value: unknown): Json[] {
  return Array.isArray(value)
    ? value.filter((item): item is Json => item !== null && typeof item === 'object')
    : [];
}

/** The search query: the organization id, the seniorities and finance titles, page 1 of 25. */
export function searchParams(organizationId: string): URLSearchParams {
  const params = new URLSearchParams();
  params.append('organization_ids[]', organizationId);
  SENIORITIES.forEach((seniority) => params.append('person_seniorities[]', seniority));
  FINANCE_TITLES.forEach((title) => params.append('person_titles[]', title));
  params.set('page', '1');
  params.set('per_page', PER_PAGE);
  return params;
}

/** The match query: the person id and a refusal to reveal personal emails. No phone is asked for. */
export function matchParams(personId: string): URLSearchParams {
  return new URLSearchParams({ id: personId, reveal_personal_emails: 'false' });
}

function checked(reply: Reply): Json {
  if (reply.status < 200 || reply.status >= 300) {
    throw failure(reply.status, reply.json, reply.retryAfter, true);
  }
  return reply.json;
}

/** Apollo gives `match_confidence` beside the person or inside it; `none` means nothing was found. */
function confidenceOf(json: Json, person: object): string {
  return text(json.match_confidence) || text((person as Json).match_confidence);
}

/** The allow-list for a match: name, title, a verified work email, LinkedIn, city and state. */
export function personFound(person: Json, apolloId: string): PersonFound {
  const verified = text(person.email_status) === 'verified';
  const email = text(person.email, 200);
  return {
    apolloId,
    firstName: text(person.first_name, 80),
    lastName: text(person.last_name, 80),
    title: text(person.title, 120),
    email: verified && email ? email : null,
    linkedinUrl: text(person.linkedin_url, 300),
    city: text(person.city, 100),
    state: text(person.state, 40),
  };
}

/** Apollo people: the search costs nothing and returns no email; a match is one credit when found. */
export function createApolloPeople(config: ApolloConfig, fetcher: typeof fetch): PeopleLookup {
  const headers = { 'x-api-key': config.apiKey, 'Cache-Control': 'no-cache' };
  const call = (path: string, params: URLSearchParams) =>
    postJson(fetcher, `${config.baseUrl}${path}?${params.toString()}`, headers, WHO, config);
  return {
    searchSent: (organizationId) => ({ organization_id: organizationId }),
    async search(organizationId): Promise<PersonHit[]> {
      const json = checked(await call(SEARCH_PATH, searchParams(organizationId)));
      return objects(json.people).flatMap((person) => {
        const id = text(person.id, 100);
        return id
          ? [{ id, title: text(person.title, 120), hasEmail: person.has_email !== false }]
          : [];
      });
    },
    async match(personId) {
      const reply = await call(MATCH_PATH, matchParams(personId));
      if (reply.status === 404) {
        return { person: null, units: 0 };
      }
      const json = checked(reply);
      const person = json.person;
      if (person === null || typeof person !== 'object' || confidenceOf(json, person) === 'none') {
        return { person: null, units: 0 };
      }
      return { person: personFound(person as Json, personId), units: 1 };
    },
  };
}

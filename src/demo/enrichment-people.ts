/**
 * The demo's fake Apollo people: a free search by organization id and a match by person id. The
 * people are obviously fictional with emails at the company's own `.test` domain. One person at Cobalt Ridge Machining
 * has the work email of a contact the demo already holds, so the "Possible match" path shows.
 */
import { SEED_COMPANIES, demoContactEmail } from './seed-data.ts';

type Json = Record<string, unknown>;

const COBALT_RIDGE = 1;
const DUPLICATE_SLOT = 1;

type Template = { first: string; last: string; title: string; verified: boolean };

/** In the order a search returns them, which is not the order the CRM ranks them in. */
const TEMPLATES: Template[] = [
  { first: 'Riley', last: 'Testcase', title: 'VP of operations', verified: true },
  { first: 'Jordan', last: 'Fakename', title: 'Director of marketing', verified: false },
  { first: 'Sam', last: 'Sample', title: 'Chief financial officer', verified: true },
  { first: 'Pat', last: 'Placeholder', title: 'Owner and founder', verified: true },
];

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '');

export const demoPersonId = (company: number, slot: number) =>
  `demo-person-${String(company + 1).padStart(3, '0')}-${slot}`;

function personOf(company: number, slot: number): Json {
  const entry = SEED_COMPANIES[company]!;
  const template = TEMPLATES[slot]!;
  const duplicate = company === COBALT_RIDGE && slot === DUPLICATE_SLOT;
  const email = duplicate
    ? demoContactEmail(COBALT_RIDGE, 1)
    : `${slug(template.first)}.${slug(template.last)}.${slug(entry.name)}@${slug(entry.name)}.test`;
  return {
    id: demoPersonId(company, slot),
    first_name: duplicate ? 'Imani' : template.first,
    last_name: duplicate ? 'Okoro' : template.last,
    title: duplicate ? 'Controller' : template.title,
    email,
    email_status: template.verified || duplicate ? 'verified' : 'guessed',
    linkedin_url: `https://www.linkedin.example/in/${slug(template.first)}-${slug(template.last)}-${company}`,
    city: entry.city,
    state: entry.state,
  };
}

/** The search answer for `organization_ids[]=demo-org-NNN`: no emails, last names obfuscated. */
export function demoPeopleSearch(params: URLSearchParams): Json {
  const org = /^demo-org-(\d{3})$/.exec(params.get('organization_ids[]') ?? '');
  const company = org ? Number(org[1]) - 1 : -1;
  if (!SEED_COMPANIES[company]) {
    return { total_entries: 0, people: [] };
  }
  const people = TEMPLATES.map((_template, slot) => {
    const person = personOf(company, slot);
    return {
      id: person.id,
      first_name: person.first_name,
      last_name_obfuscated: `${String(person.last_name).slice(0, 2)}***`,
      title: person.title,
      has_email: true,
    };
  });
  return { total_entries: people.length, people };
}

/** The match answer for a person id; an unknown id is a match with no confidence, which costs nothing. */
export function demoPeopleMatch(params: URLSearchParams): Json {
  const found = /^demo-person-(\d{3})-(\d)$/.exec(params.get('id') ?? '');
  const company = found ? Number(found[1]) - 1 : -1;
  const slot = found ? Number(found[2]) : -1;
  if (!SEED_COMPANIES[company] || !TEMPLATES[slot]) {
    return { person: null, match_confidence: 'none' };
  }
  return { person: personOf(company, slot), match_confidence: 'high' };
}

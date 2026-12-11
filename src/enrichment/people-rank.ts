import type { PersonHit } from './types.ts';

/** The most people one lookup matches, which is the most units it reserves. */
export const PEOPLE_LIMIT = 10;

/** In the order the owner asked for: owner, founder, c_suite, partner, finance titles, vp, head, director. */
const RANKS: RegExp[] = [
  /\bowner\b/i,
  /\bfounder\b/i,
  /\b(ceo|cfo|coo|cto|cmo|chief|president)\b/i,
  /\bpartner\b/i,
  /\b(controller|treasurer|finance|financial|accounting)\b/i,
  /\b(vp|vice president)\b/i,
  /\bhead\b/i,
  /\bdirector\b/i,
];

export function rankOf(title: string): number {
  const found = RANKS.findIndex((pattern) => pattern.test(title));
  return found < 0 ? RANKS.length : found;
}

/**
 * At most 10 people, best rank first. People of the same rank stay in Apollo's order. Someone
 * Apollo says has no email is left out: a match costs a credit and could bring nothing.
 */
export function choosePeople(hits: PersonHit[]): PersonHit[] {
  const seen = new Set<string>();
  const unique = hits.filter((hit) => hit.hasEmail && !seen.has(hit.id) && seen.add(hit.id));
  return unique
    .map((hit, position) => ({ hit, position, rank: rankOf(hit.title) }))
    .sort((a, b) => a.rank - b.rank || a.position - b.position)
    .slice(0, PEOPLE_LIMIT)
    .map((item) => item.hit);
}

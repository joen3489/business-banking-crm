/**
 * Finds the business name among the lines of a card that no other rule placed. A line is a company
 * when it is in title case, is not a person's name or an address, and either ends in a legal suffix
 * or holds the stem of the card's email or website domain ("Brody Landscape Supply" and
 * brodylandscape.test).
 */
import { websiteDomain } from './card-types.ts';

const FREE_MAIL_STEMS = new Set([
  'gmail',
  'googlemail',
  'yahoo',
  'outlook',
  'hotmail',
  'live',
  'aol',
  'icloud',
  'me',
  'msn',
  'comcast',
  'proton',
  'protonmail',
]);
const SMALL_WORDS = new Set(['and', 'of', 'the', 'for', '&', 'at', 'on', 'de', 'la']);
const MIN_STEM = 4;
const MAX_WORDS = 6;
const LEGAL_END =
  /\b(?:l\.?l\.?c|inc|corp|co|company|l\.?l\.?p|pllc|p\.?c|group|partners|holdings)\.?$/i;

function lettersOnly(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The part of a domain before its ending: "brodylandscape" for "mail.brodylandscape.test". */
export function domainStem(domain: string): string {
  const labels = domain.split('.').filter(Boolean);
  return lettersOnly(labels[labels.length - 2] ?? '');
}

/** The stems of the card's own email and website domains; a free mail provider has none. */
export function cardStems(emails: readonly string[], website: string): string[] {
  const domains = [...emails.map((email) => email.split('@')[1] ?? ''), websiteDomain(website)];
  const stems = domains.map(domainStem).filter((stem) => stem.length >= MIN_STEM);
  return stems.filter((stem) => !FREE_MAIL_STEMS.has(stem));
}

/** Every word starts with a capital (or digit), apart from small joining words. */
export function isTitleCase(line: string): boolean {
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > MAX_WORDS) {
    return false;
  }
  return words.every((word) => SMALL_WORDS.has(word) || /^[\p{Lu}\d(]/u.test(word));
}

function holdsStem(line: string, stems: readonly string[]): boolean {
  const flat = lettersOnly(line);
  return stems.some((stem) => flat.includes(stem) || (flat.length >= 5 && stem.includes(flat)));
}

/** Score 0 to 4: title case, not a person, not an address, and the legal suffix or domain signal. */
export function companyScore(line: string, signals: CompanySignals): number {
  if (line.length > 80 || line.includes('@')) {
    return 0;
  }
  const signal = LEGAL_END.test(line) || holdsStem(line, signals.stems);
  return [
    isTitleCase(line),
    !signals.personLines.includes(line),
    !signals.isAddress(line),
    signal,
  ].filter(Boolean).length;
}

export type CompanySignals = {
  stems: readonly string[];
  personLines: readonly string[];
  isAddress: (line: string) => boolean;
};

const PASSING_SCORE = 4;

/** The first line that passes every test, or null. */
export function pickCompanyLine(lines: readonly string[], signals: CompanySignals): string | null {
  return lines.find((line) => companyScore(line, signals) >= PASSING_SCORE) ?? null;
}

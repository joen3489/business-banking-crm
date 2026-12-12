/**
 * Reads the text of a business card (typed, copied from a phone's Live Text or Lens, or the vCard in
 * its QR code) into contact fields. No guessing beyond fixed rules: the same text always gives the
 * same fields, and every line it did not use is returned, so nothing disappears.
 */
import { companyIndex, companyKey, emptyCard, matchCompany } from './card-types.ts';
import type { CardAddress, CompanyIndex, KnownCompany, ParsedCard } from './card-types.ts';
import { MAX_LINE_CHARS, cleanLine, isLabelOnly, splitLines, takeDetails } from './card-lines.ts';
import { cardStems, pickCompanyLine } from './card-company.ts';
import { looksLikeVCard, parseVCard } from './card-vcard.ts';

/** The most card text one parse reads; the rest is cut off and the page says so. */
export const MAX_CARD_CHARS = 8192;

export type { CardAddress, CardPhone, KnownCompany, ParsedCard } from './card-types.ts';

const TITLE_WORDS = [
  'President',
  'CEO',
  'CFO',
  'COO',
  'CTO',
  'CIO',
  'Owner',
  'Founder',
  'Partner',
  'Principal',
  'VP',
  'SVP',
  'EVP',
  'Vice President',
  'Director',
  'Manager',
  'Controller',
  'Officer',
  'Broker',
  'Agent',
  'CPA',
  'Attorney',
  'Treasurer',
  'Chairman',
  'Proprietor',
  'Administrator',
  'Advisor',
  'Banker',
  'Lender',
  'Realtor',
  'Consultant',
  'Accountant',
  'Bookkeeper',
  'Supervisor',
  'Chief',
];
const TITLE = new RegExp(`\\b(?:${TITLE_WORDS.join('|')})\\b`, 'i');
const COMPANY_END =
  /\b(?:l\.?l\.?c|inc|corp|co|company|l\.?l\.?p|pllc|p\.?c|group|partners|holdings|bank|credit union)\.?$/i;
const CREDENTIALS = new Set([
  'CPA',
  'CFP',
  'CFA',
  'CPCU',
  'CLU',
  'CMA',
  'CCIM',
  'MBA',
  'JD',
  'ESQ',
]);
const CREDENTIAL_TOKEN = /^[A-Za-z][A-Za-z.]{1,7}$/;
const NAME_WORD = /^\p{L}[\p{L}'’.-]*$/u;
const PO_BOX = /\bP\.?\s?O\.?\s+Box\s+\w+/i;
const STREET =
  /^\d+[A-Za-z]?\s+.*\b(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Pkwy|Parkway|Hwy|Highway|Ct|Court|Pl|Place|Cir|Circle|Sq|Square)\b/i;
const UNIT_LINE = /^(?:Suite|Ste|Unit|Floor|Fl)\b\.?\s*\w+/i;
const STATE_ZIP = /\b([A-Z]{2})\.?\s+(\d{5})(?:-(\d{4}))?$/;
const STATE_ONLY = /(?:,\s*|\s)([A-Z]{2})\.?$/;
const STATES = new Set(
  'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(
    ' ',
  ),
);

type StateEnd = { index: number; state: string; postalCode: string };

/** "OH 43604" or "OH" at the end of a line, where the state is a real one ("Toledo OH"). */
function stateEnd(line: string): StateEnd | null {
  const zip = STATE_ZIP.exec(line);
  if (zip) {
    return {
      index: zip.index,
      state: zip[1] ?? '',
      postalCode: zip[3] ? `${zip[2]}-${zip[3]}` : (zip[2] ?? ''),
    };
  }
  const only = STATE_ONLY.exec(line);
  const state = only?.[1] ?? '';
  return only && STATES.has(state) && /[a-z]/.test(line.slice(0, only.index))
    ? { index: only.index, state, postalCode: '' }
    : null;
}

function isAddressLine(line: string): boolean {
  const withComma = line.includes(',') && stateEnd(line) !== null;
  return (
    PO_BOX.test(line) ||
    STREET.test(line) ||
    UNIT_LINE.test(line) ||
    STATE_ZIP.test(line) ||
    withComma
  );
}

/** Street from the lines before the city line; city, state and ZIP from "City, ST 12345" or "City, ST". */
export function parseAddress(lines: string[]): CardAddress {
  const address: CardAddress = { street: '', city: '', state: '', postalCode: '' };
  const streets: string[] = [];
  for (const line of lines) {
    const end = stateEnd(line);
    if (!end) {
      streets.push(line);
      continue;
    }
    const before = line.slice(0, end.index).replace(/[,\s]+$/, '');
    const parts = before.split(/\s*,\s*/).filter(Boolean);
    address.city = parts.pop() ?? '';
    streets.push(...parts);
    address.state = end.state;
    address.postalCode = end.postalCode;
  }
  address.street = streets.join(', ');
  return address;
}

function titleCase(word: string): string {
  const lower = word.toLowerCase();
  return lower.replace(
    /(^|[-'’])(\p{L})/gu,
    (_all, edge: string, letter: string) => `${edge}${letter.toUpperCase()}`,
  );
}

function nameWords(text: string): string[] | null {
  const words = text.split(/\s+/).filter(Boolean);
  const valid = words.length >= 2 && words.length <= 4 && words.every((w) => NAME_WORD.test(w));
  if (!valid) {
    return null;
  }
  const shouting = words.every((word) => word === word.toUpperCase());
  return shouting ? words.map(titleCase) : words;
}

/** "Gideon Marsh, CPA, CFP" or "Gideon Marsh CPA": the name words and the credentials after them. */
function nameWithCredentials(line: string): { words: string[]; creds: string[] } | null {
  const [head = '', ...tail] = line.split(/\s*,\s*/);
  const creds = tail.filter((part) => CREDENTIAL_TOKEN.test(part));
  let headText = head;
  const last = head.split(/\s+/).pop() ?? '';
  if (tail.length === 0 && CREDENTIALS.has(last.toUpperCase())) {
    creds.push(last);
    headText = head.slice(0, head.length - last.length).trim();
  }
  const words = nameWords(headText);
  const valid = words && creds.length > 0 && creds.length === Math.max(tail.length, 1);
  return valid && !TITLE.test(headText) ? { words, creds } : null;
}

type Work = {
  card: ParsedCard;
  companies: CompanyIndex;
  addressLines: string[];
  credentials: string[];
  candidates: string[];
};

function setName(card: ParsedCard, words: string[]): void {
  card.lastName = words[words.length - 1] ?? '';
  card.firstName = words.slice(0, -1).join(' ');
}

function isKnownCompanyName(work: Work, line: string): boolean {
  return work.companies.has(companyKey(line));
}

/** Puts one cleaned line where it belongs: address, company, name with credentials, title, or later. */
function classify(work: Work, line: string): void {
  const { card } = work;
  const named = nameWithCredentials(line);
  if (isAddressLine(line)) {
    work.addressLines.push(line);
  } else if (!card.company && (COMPANY_END.test(line) || isKnownCompanyName(work, line))) {
    card.company = line;
  } else if (named && !card.lastName) {
    setName(card, named.words);
    work.credentials.push(...named.creds);
  } else if (!card.title && TITLE.test(line)) {
    card.title = line;
  } else {
    work.candidates.push(line);
  }
}

function takeLine(work: Work, raw: string): void {
  const { card } = work;
  const details = takeDetails(raw);
  card.emails.push(...details.emails);
  card.phones.push(...details.phones);
  card.unused.push(...details.faxes);
  const [first, ...more] = details.websites;
  card.website ||= first ?? '';
  card.unused.push(...more);
  const rest = cleanLine(details.rest);
  if (rest !== '' && !isLabelOnly(rest)) {
    classify(work, rest);
  }
}

/** The unplaced line that looks like the business name, when the card printed no company line. */
function pickCompany(work: Work): number {
  const { card } = work;
  if (card.company) {
    return -1;
  }
  const signals = {
    stems: cardStems(card.emails, card.website),
    personLines: [[card.firstName, card.lastName].filter(Boolean).join(' ')],
    isAddress: isAddressLine,
  };
  const line = pickCompanyLine(work.candidates, signals);
  const index = line === null ? -1 : work.candidates.indexOf(line);
  // With no other line that could be the person, a name-shaped line is the person.
  const names = work.candidates.filter((candidate) => nameWords(candidate));
  const onlyName = !card.lastName && names.length === 1 && names[0] === line;
  return onlyName ? -1 : index;
}

/** Leftover lines: the business name, then the first line that looks like a person's name. */
function takeNameFromCandidates(work: Work): void {
  const { card } = work;
  const companyAt = pickCompany(work);
  work.candidates.forEach((line, index) => {
    const words = card.lastName || index === companyAt ? null : nameWords(line);
    if (index === companyAt) {
      card.company = line;
    } else if (words) {
      setName(card, words);
    } else {
      card.unused.push(line);
    }
  });
}

function parsePlain(text: string, companies: CompanyIndex): ParsedCard {
  const work: Work = {
    card: emptyCard(),
    companies,
    addressLines: [],
    credentials: [],
    candidates: [],
  };
  for (const raw of splitLines(text)) {
    if (raw.length > MAX_LINE_CHARS) {
      work.card.unused.push(raw);
    } else {
      takeLine(work, raw);
    }
  }
  takeNameFromCandidates(work);
  const { card } = work;
  card.address = parseAddress(work.addressLines);
  card.title = [card.title, ...work.credentials].filter(Boolean).join(', ');
  return card;
}

/** The longest note `card.save` takes. */
export const MAX_CARD_NOTE = 4000;

const SHORTENED = '\n(Card text shortened to fit the note.)';

/** Keeps the prefilled note within what `card.save` takes, so a long card never fails at save. */
function fitNote(note: string): string {
  if (note.length <= MAX_CARD_NOTE) {
    return note;
  }
  return note.slice(0, MAX_CARD_NOTE - SHORTENED.length).trimEnd() + SHORTENED;
}

/** Reads card text; a vCard (what a card's QR code gives) is read field by field, anything else line by line. */
export function parseCard(text: string, known: readonly KnownCompany[] = []): ParsedCard {
  const read = text.slice(0, MAX_CARD_CHARS);
  const companies = companyIndex(known);
  const card = looksLikeVCard(read) ? parseVCard(read) : parsePlain(read, companies);
  card.note = fitNote([card.note, ...card.unused].filter(Boolean).join('\n'));
  return matchCompany(card, known, companies);
}

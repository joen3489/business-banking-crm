import type { CardPhone } from './card-types.ts';

/** What one line of card text held besides its contact details. */
export type LineDetails = {
  emails: string[];
  websites: string[];
  phones: CardPhone[];
  faxes: string[];
  rest: string;
};

/** A line longer than this is not read for details; it goes to the unused text whole. */
export const MAX_LINE_CHARS = 200;

// Every quantifier is bounded and no two neighbours can match the same characters, so a pattern
// never backtracks more than a few hundred steps on a line of at most MAX_LINE_CHARS.
const EMAIL = /[^\s@<>()|,;]{1,64}@[^\s@<>()|,;]{1,190}\.[A-Za-z]{2,24}/g;
const WEBSITE =
  /(?:https?:\/\/|www\.)[^\s,;|]{1,190}|(?<![@\w.-])[a-z0-9][a-z0-9-]{0,62}(?:\.[a-z0-9-]{1,63}){0,8}\.(?:com|net|org|biz|us|co|io|bank|coop|edu|gov|info|cu)(?:\/[^\s,;|]{0,190})?(?![\w@-])/gi;
const PHONE =
  /(?<!\d)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)(?:\s*(?:x|ext\.?|extension)\s*\d{1,6})?/gi;
const LEADING_LABEL = /(?<![A-Za-z])([A-Za-z]{1,9})[\s.:-]{0,40}$/;
const TRAILING_LABEL = /^\s{0,20}[([]\s{0,20}([A-Za-z]{1,9})\s{0,20}[)\]]/;
const LABEL_WORDS =
  /\b(?:e|em|email|e-mail|mail|web|website|url|www|visit|us|at|t|tel|telephone|phone|ph|m|mobile|cell|o|office|f|fax|direct|d|p|w|work)\b/gi;

type PhoneKind = 'mobile' | 'work' | 'fax';

const PHONE_LABELS: Record<string, PhoneKind> = {
  m: 'mobile',
  mobile: 'mobile',
  cell: 'mobile',
  c: 'mobile',
  o: 'work',
  office: 'work',
  t: 'work',
  tel: 'work',
  telephone: 'work',
  phone: 'work',
  ph: 'work',
  p: 'work',
  direct: 'work',
  d: 'work',
  w: 'work',
  work: 'work',
  f: 'fax',
  fax: 'fax',
};

function trimEnd(value: string): string {
  let end = value.length;
  while (end > 0 && '.,;:'.includes(value.charAt(end - 1))) {
    end -= 1;
  }
  return value.slice(0, end);
}

function takeAll(line: string, pattern: RegExp): { found: string[]; rest: string } {
  const found = [...line.matchAll(pattern)].map((match) => trimEnd(match[0].trim()));
  return { found, rest: line.replace(pattern, ' ') };
}

function labelBefore(before: string): { kind: PhoneKind; start: number } | null {
  const match = LEADING_LABEL.exec(before);
  const kind = PHONE_LABELS[(match?.[1] ?? '').toLowerCase()];
  return match && kind ? { kind, start: match.index } : null;
}

function labelAfter(after: string): { kind: PhoneKind; length: number } | null {
  const match = TRAILING_LABEL.exec(after);
  const kind = PHONE_LABELS[(match?.[1] ?? '').toLowerCase()];
  return match && kind ? { kind, length: match[0].length } : null;
}

type Phones = { phones: CardPhone[]; faxes: string[]; rest: string };

type Found = { kind: PhoneKind | null; keep: string; next: number };

/** One phone match: its label (before or after the number), and what to keep of the text before it. */
function readPhone(line: string, match: RegExpExecArray, cursor: number): Found {
  const before = line.slice(cursor, match.index);
  const end = match.index + match[0].length;
  const lead = labelBefore(before);
  const trail = lead ? null : labelAfter(line.slice(end));
  return {
    kind: lead?.kind ?? trail?.kind ?? null,
    keep: lead ? before.slice(0, lead.start) : before,
    next: end + (trail?.length ?? 0),
  };
}

/** Phone numbers with the label before or after each ("M 419-555-0142", "419.555.0142 (cell)"). */
function takePhones(line: string): Phones {
  const phones: CardPhone[] = [];
  const faxes: string[] = [];
  let kept = '';
  let cursor = 0;
  for (const match of line.matchAll(PHONE)) {
    const found = readPhone(line, match, cursor);
    kept += `${found.keep} `;
    cursor = found.next;
    if (found.kind === 'fax') {
      faxes.push(`${match[0].trim()} (fax)`);
    } else {
      phones.push({ value: match[0].trim(), label: found.kind });
    }
  }
  return { phones, faxes, rest: kept + line.slice(cursor) };
}

/** The emails, websites and phones in one line, and what is left of the line. */
export function takeDetails(line: string): LineDetails {
  const emails = takeAll(line, EMAIL);
  const websites = takeAll(emails.rest, WEBSITE);
  const phones = takePhones(websites.rest);
  return {
    emails: emails.found,
    websites: websites.found,
    phones: phones.phones,
    faxes: phones.faxes,
    rest: phones.rest,
  };
}

/** True when nothing but punctuation and labels such as "E:" or "Tel" is left of a line. */
export function isLabelOnly(rest: string): boolean {
  return rest.replace(LABEL_WORDS, '').replace(/[^\p{L}\p{N}]/gu, '') === '';
}

/** Splits card text into lines, also at the bars and bullets that stand in for line breaks. */
export function splitLines(text: string): string[] {
  return text
    .split(/\r\n|\r|\n|[|\u2022\u00B7\u2016*]/)
    .map((line) => line.replace(/[\u00A0\u2000-\u200B]/g, ' ').trim())
    .filter((line) => line !== '');
}

/** A line without the stray marks OCR leaves at its ends; a closing period (Inc.) stays. */
export function cleanLine(line: string): string {
  return line
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}(+#@]+/u, '')
    .replace(/(?<=^|[\p{L}\p{N})#.])[^\p{L}\p{N})#.]+$/u, '')
    .trim();
}

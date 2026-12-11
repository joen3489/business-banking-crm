import { emptyCard } from './card-types.ts';
import type { ParsedCard } from './card-types.ts';

type Property = { name: string; types: string[]; value: string; encoded: boolean };

/** Properties that only describe the file itself. */
const STRUCTURAL = new Set(['BEGIN', 'END', 'VERSION', 'PRODID', 'REV', 'UID', 'CHARSET']);

export function looksLikeVCard(text: string): boolean {
  return /^\s*BEGIN:VCARD/im.test(text);
}

/** Joins folded lines: a line that starts with a space or tab continues the one before it. */
function unfold(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    if (/^[ \t]/.test(raw) && lines.length > 0) {
      lines[lines.length - 1] += raw.slice(1);
    } else {
      lines.push(raw);
    }
  }
  return lines.filter((line) => line.trim() !== '');
}

function decodeQuotedPrintable(value: string): string {
  const bytes = value
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

function unescapeValue(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_all, char: string) => (/n/i.test(char) ? '\n' : char));
}

function parseProperty(line: string): Property | null {
  const colon = line.indexOf(':');
  if (colon < 1) {
    return null;
  }
  const [head = '', ...params] = line.slice(0, colon).split(';');
  const name = (head.split('.').pop() ?? head).toUpperCase();
  const tokens = params.flatMap((param) => {
    const [key, value] = param.includes('=') ? param.split('=') : ['TYPE', param];
    return key?.toUpperCase() === 'TYPE' ? (value ?? '').replace(/"/g, '').split(',') : [];
  });
  const types = tokens.map((token) => token.trim().toUpperCase());
  const encoded = params.some((param) =>
    /ENCODING=QUOTED-PRINTABLE|^QUOTED-PRINTABLE$/i.test(param),
  );
  return { name, types, value: line.slice(colon + 1), encoded };
}

function valueOf(property: Property): string {
  const text = property.encoded ? decodeQuotedPrintable(property.value) : property.value;
  return text.trim();
}

/** Components of a structured value (N, ORG, ADR), split on unescaped semicolons. */
function components(value: string): string[] {
  return value.split(/(?<!\\);/).map((part) => unescapeValue(part).trim());
}

function phoneLabel(types: string[]): 'mobile' | 'work' | null {
  if (types.includes('CELL') || types.includes('MOBILE')) {
    return 'mobile';
  }
  return types.some((type) => ['WORK', 'VOICE', 'MSG', 'PREF'].includes(type)) ? 'work' : null;
}

function addName(card: ParsedCard, property: Property): void {
  const [last = '', first = '', middle = ''] = components(valueOf(property));
  card.firstName = [first, middle].filter(Boolean).join(' ');
  card.lastName = last;
}

function addFormattedName(card: ParsedCard, property: Property): void {
  if (card.lastName || card.firstName) {
    return;
  }
  const words = unescapeValue(valueOf(property)).split(/\s+/).filter(Boolean);
  card.lastName = words.length > 1 ? (words.pop() ?? '') : '';
  card.firstName = words.join(' ');
}

function addAddress(card: ParsedCard, property: Property): void {
  const [, extended = '', street = '', city = '', state = '', postalCode = ''] = components(
    valueOf(property),
  );
  card.address = {
    street: [street, extended].filter(Boolean).join(', '),
    city,
    state,
    postalCode,
  };
}

function addPhone(card: ParsedCard, property: Property): void {
  const value = unescapeValue(valueOf(property)).replace(/^tel:/i, '');
  if (property.types.includes('FAX')) {
    card.unused.push(`Fax: ${value}`);
  } else if (value) {
    card.phones.push({ value, label: phoneLabel(property.types) });
  }
}

function addOrganization(card: ParsedCard, property: Property): void {
  const [company = '', ...rest] = components(valueOf(property));
  card.company ||= company;
  const department = rest.filter(Boolean).join(', ');
  if (department) {
    card.unused.push(`Department: ${department}`);
  }
}

type Handler = (card: ParsedCard, property: Property) => void;

const HANDLERS: Record<string, Handler> = {
  N: addName,
  FN: addFormattedName,
  ORG: addOrganization,
  TITLE: (card, property) => void (card.title ||= unescapeValue(valueOf(property))),
  EMAIL: (card, property) => void card.emails.push(valueOf(property)),
  TEL: addPhone,
  URL: (card, property) => void (card.website ||= valueOf(property)),
  ADR: addAddress,
  NOTE: (card, property) => void (card.note = unescapeValue(valueOf(property))),
};

function apply(card: ParsedCard, property: Property): void {
  const handler = HANDLERS[property.name];
  if (handler) {
    handler(card, property);
  } else if (!STRUCTURAL.has(property.name)) {
    const shown = property.name === 'PHOTO' ? '(photo not kept)' : valueOf(property);
    card.unused.push(`${property.name}: ${shown}`);
  }
}

/** The first vCard in the text (2.1, 3.0 or 4.0). A second card is named in the unused text. */
export function parseVCard(text: string): ParsedCard {
  const card = emptyCard();
  let cards = 0;
  for (const line of unfold(text)) {
    const property = parseProperty(line);
    if (property?.name === 'BEGIN') {
      cards += 1;
    }
    if (property && cards <= 1) {
      apply(card, property);
    }
  }
  if (cards > 1) {
    card.unused.push('The text holds more than one card; only the first was read.');
  }
  return card;
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_CARD_CHARS, MAX_CARD_NOTE, parseCard } from '../src/domain/card-parse.ts';
import { MAX_LINE_CHARS } from '../src/domain/card-lines.ts';

const CAP = MAX_CARD_CHARS;
/** Strings that made a backtracking pattern in the reader slow, each built to a given length. */
const PATHOLOGICAL: Record<string, (length: number) => string> = {
  'letters with no @': (n) => 'a'.repeat(n),
  'a@a@a@': (n) => 'a@'.repeat(n / 2),
  'dots then an email': (n) => `${'.'.repeat(n - 8)}a@b.com`,
  'a.a.a.a': (n) => 'a.'.repeat(n / 2),
  'www dashes': (n) => `x ${'a-'.repeat(n / 2)}.zz`,
  'marks then a letter': (n) => `a${'!'.repeat(n - 2)}a`,
  'spaces between letters': (n) => `a${' '.repeat(n - 2)}a`,
  'label then spaces then a phone': (n) => `a${' '.repeat(n - 20)}1 419-555-0142`,
  'label then colons then a phone': (n) => `a${':'.repeat(n - 20)}1 419-555-0142`,
  digits: (n) => '1'.repeat(n),
  'phones with extensions': (n) => '419-555-0142 x'.repeat(n / 14),
  'open parentheses': (n) => '(419) '.repeat(n / 6),
  'street words': (n) => `1 ${'St '.repeat(n / 3)}x`,
  commas: (n) => `Ann Lee${', '.repeat(n / 2)}`,
  'short lines': (n) => 'bb|'.repeat(n / 3),
  'folded vCard lines': (n) => `BEGIN:VCARD\n${'N:a\n x'.repeat(n / 7)}`,
  'vCard semicolons': (n) => `BEGIN:VCARD\nN:${'\\;'.repeat(n / 2)}`,
  'quoted-printable': (n) => `BEGIN:VCARD\nNOTE;ENCODING=QUOTED-PRINTABLE:${'=4'.repeat(n / 2)}`,
  'name words': (n) => 'Ab '.repeat(n / 3),
  emoji: (n) => '\u{1F600}'.repeat(n / 2),
};

function millis(text: string, known: Parameters<typeof parseCard>[1] = []): number {
  const started = performance.now();
  parseCard(text, known);
  return performance.now() - started;
}

/** The same pattern as many lines just under the line limit, so every line is read in full. */
function asLines(make: (length: number) => string): string {
  const line = make(MAX_LINE_CHARS - 1);
  return Array.from({ length: Math.ceil(CAP / MAX_LINE_CHARS) }, () => line).join('\n');
}

test('every pathological input at the cap parses in under 250 ms', () => {
  parseCard('Warm Up\nwarm@up.example');
  for (const [label, make] of Object.entries(PATHOLOGICAL)) {
    assert.ok(millis(make(CAP)) < 250, `${label}, one line`);
    assert.ok(millis(make(CAP * 8)) < 250, `${label}, far over the cap`);
    assert.ok(millis(asLines(make)) < 250, `${label}, in lines of ${MAX_LINE_CHARS - 1}`);
  }
});

test('a line over the line limit goes to the unused text and is not read for details', () => {
  const long = `${'x'.repeat(MAX_LINE_CHARS)}@example.com 419-555-0142`;
  const card = parseCard(`Wes Hartigan\n${long}`);
  assert.deepEqual(card.emails, []);
  assert.deepEqual(card.phones, []);
  assert.ok(card.note.includes(long));
  assert.equal(card.lastName, 'Hartigan');
});

test('text past the cap is not read', () => {
  const card = parseCard(`${'filler\n'.repeat(1200)}late@example.com`);
  assert.deepEqual(card.emails, []);
});

test('a long paste against a directory of 2,000 companies stays under 200 ms', () => {
  const known = Array.from({ length: 2000 }, (_, index) => ({
    id: String(index),
    name: `Company Number ${index} Holdings, LLC`,
    domains: [`c${index}.test`],
  }));
  parseCard('Warm Up', known);
  for (const text of ['bb|'.repeat(CAP), 'bb\n'.repeat(CAP), 'Company Number 7\n'.repeat(CAP)]) {
    assert.ok(millis(text, known) < 200);
  }
  assert.equal(parseCard('Company Number 1999 Holdings\nAnn Lee', known).companyId, '1999');
});

test('a card with many unused lines still fits the note card.save takes', () => {
  const lines = Array.from(
    { length: 150 },
    (_line, index) => `Branch office number ${index} on Main`,
  );
  const card = parseCard(['Wes Hartigan', ...lines].join('\n'));
  assert.ok(card.note.length <= MAX_CARD_NOTE, `note is ${card.note.length} characters`);
  assert.match(card.note, /Card text shortened to fit the note\./);
});

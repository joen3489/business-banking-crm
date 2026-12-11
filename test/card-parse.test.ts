import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseAddress, parseCard } from '../src/domain/card-parse.ts';
import type { KnownCompany } from '../src/domain/card-parse.ts';
import { sensitiveReason } from '../src/domain/sensitive.ts';

const DIRECTORY = join(import.meta.dirname, 'fixtures', 'cards');

/** The companies the fixture cards may match: by printed name, or by the domain of an email. */
const KNOWN: KnownCompany[] = [
  { id: 'company-brindle', name: 'Brindle Creek Bakery', domains: ['brindlecreekbakery.test'] },
  { id: 'company-cobalt', name: 'Cobalt Ridge Machining', domains: ['cobaltridgemachining.test'] },
];

const CARDS = readdirSync(DIRECTORY).filter((name) => /\.(txt|vcf)$/.test(name));

test('there are golden cards for plain text, vCard 2.1, 3 and 4, and messy text', () => {
  assert.ok(CARDS.length >= 12, `${CARDS.length} fixture cards`);
  for (const kind of ['vcard21', 'vcard3', 'vcard4', 'plain-messy']) {
    assert.ok(
      CARDS.some((name) => name.startsWith(kind)),
      kind,
    );
  }
});

for (const name of CARDS) {
  test(`golden card ${name} reads the same every time`, () => {
    const text = readFileSync(join(DIRECTORY, name), 'utf8');
    const goldenPath = join(DIRECTORY, name.replace(/\.(txt|vcf)$/, '.json'));
    const parsed = parseCard(text, KNOWN);
    if (process.env.UPDATE_GOLDEN === '1') {
      writeFileSync(goldenPath, `${JSON.stringify(parsed, null, 2)}\n`);
    }
    assert.deepEqual(parsed, JSON.parse(readFileSync(goldenPath, 'utf8')));
    assert.deepEqual(parseCard(text, KNOWN), parsed);
  });
}

test('a card with nine digits that pass the routing check is refused by the sensitive screen', () => {
  const text = readFileSync(join(DIRECTORY, 'plain-sensitive-number.txt'), 'utf8');
  const parsed = parseCard(text, KNOWN);
  assert.equal(sensitiveReason(text), 'account or routing number');
  assert.ok(parsed.unused.includes('Routing 021000021'), 'the line is kept, not dropped');
});

test('every line of a card is either used or listed as unused text', () => {
  const text = readFileSync(join(DIRECTORY, 'plain-fax-website.txt'), 'utf8');
  const parsed = parseCard(text, KNOWN);
  assert.deepEqual(parsed.unused, [
    '(216) 555-0101 (fax)',
    'Voss Commercial Brokerage',
    'Member, Realtors Association',
  ]);
  assert.equal(parsed.phones.length, 1);
});

test('a card matches an existing company by its printed name, even when the legal ending differs', () => {
  const parsed = parseCard('Gideon Marsh\nCobalt Ridge Machining, Inc.\nPresident', KNOWN);
  assert.equal(parsed.companyId, 'company-cobalt');
  assert.equal(parsed.company, 'Cobalt Ridge Machining, Inc.');
});

test('a free mail address never picks a company', () => {
  const known = [{ id: 'x', name: 'Gmail Fans', domains: ['gmail.com'] }];
  assert.equal(parseCard('Pat Lee\npat@gmail.com', known).companyId, null);
});

test('an address splits into street, city, state and ZIP', () => {
  assert.deepEqual(parseAddress(['500 Polaris Pkwy', 'Suite 12', 'Columbus, OH 43240-1100']), {
    street: '500 Polaris Pkwy, Suite 12',
    city: 'Columbus',
    state: 'OH',
    postalCode: '43240-1100',
  });
});

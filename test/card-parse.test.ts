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
  { id: 'company-marlow', name: 'Marlow Freight Lines Inc.', domains: ['marlowfreight.test'] },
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
  assert.deepEqual(parsed.unused, ['(216) 555-0101 (fax)', 'Member, Realtors Association']);
  assert.equal(parsed.company, 'Voss Commercial Brokerage');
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

test('an unplaced business name with no legal ending fills the company, and a person never does', () => {
  const brody = parseCard('Dana Brody\nBrody Landscape Supply\ndana@brodylandscape.test', KNOWN);
  assert.equal(brody.company, 'Brody Landscape Supply');
  assert.equal(brody.lastName, 'Brody');
  const person = parseCard('Jane Doe\njane@janedoe.test', KNOWN);
  assert.equal(person.company, '');
  assert.equal(person.lastName, 'Doe');
  const gmail = parseCard('Dana Brody\nBrody Landscape Supply\nbrody@gmail.com', KNOWN);
  assert.equal(gmail.company, '');
});

test('a business name with no ending is matched to the existing company by its email domain', () => {
  const parsed = parseCard('Tomas Reyes\nDispatch Desk\nt@marlowfreight.test', KNOWN);
  assert.equal(parsed.companyId, 'company-marlow');
});

test('an address with a city and state but no ZIP is split', () => {
  assert.deepEqual(parseAddress(['2210 Canal Rd, Toledo OH']), {
    street: '2210 Canal Rd',
    city: 'Toledo',
    state: 'OH',
    postalCode: '',
  });
  assert.deepEqual(parseAddress(['2210 Canal Rd', 'Suite 4', 'Toledo, OH 43604']), {
    street: '2210 Canal Rd, Suite 4',
    city: 'Toledo',
    state: 'OH',
    postalCode: '43604',
  });
});

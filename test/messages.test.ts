import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import {
  describeIssues,
  fieldIssues,
  fieldLabel,
  lowerFirst,
  namedIssue,
} from '../src/commands/messages.ts';

const schema = z
  .object({
    street: z.string().trim().min(1).max(5),
    count: z.number().int().min(2).max(9),
    purchasePriceCents: z.number().int().min(100000).max(500000),
    rateBasisPoints: z.number().int(),
    kind: z.enum(['single_family', 'land']),
    acquiredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD'),
    ownerPartyId: z.uuid(),
  })
  .strict();

const valid = {
  street: 'Oak',
  count: 3,
  purchasePriceCents: 200000,
  rateBasisPoints: 650,
  kind: 'land',
  acquiredOn: '2026-01-02',
  ownerPartyId: '123e4567-e89b-42d3-a456-426614174000',
};

const cases: [string, Record<string, unknown>, string][] = [
  ['missing', { street: undefined }, 'Street is required.'],
  ['null', { street: null }, 'Street is required.'],
  ['empty string', { street: '  ' }, 'Street is required.'],
  ['too long', { street: 'abcdefg' }, 'Street must be 5 characters or fewer.'],
  [
    'NaN cents',
    { purchasePriceCents: NaN },
    'Purchase price must be a dollar amount like 1,500.00.',
  ],
  ['NaN basis points', { rateBasisPoints: NaN }, 'Rate must be a percent like 6.5.'],
  ['NaN plain', { count: NaN }, 'Count must be a whole number.'],
  ['fraction', { count: 2.5 }, 'Count must be a whole number.'],
  ['too small', { count: 1 }, 'Count must be at least 2.'],
  ['too big', { count: 10 }, 'Count must be at most 9.'],
  ['cents too small', { purchasePriceCents: 5 }, 'Purchase price must be at least $1,000.00.'],
  ['cents too big', { purchasePriceCents: 900000 }, 'Purchase price must be at most $5,000.00.'],
  ['enum', { kind: 'x' }, 'Kind must be one of: single family, land.'],
  ['date', { acquiredOn: 'soon' }, 'Acquired on must be a date (YYYY-MM-DD).'],
  ['uuid', { ownerPartyId: 'nope' }, 'Owner is not a valid selection.'],
  ['unknown key', { extra: 1 }, 'Unrecognized fields: extra.'],
];

for (const [name, change, expected] of cases) {
  test(`message for ${name}`, () => {
    const result = schema.safeParse({ ...valid, ...change });
    assert.equal(result.success, false);
    assert.equal(describeIssues(result.error?.issues ?? []), expected);
  });
}

test('more than three issues are cut with a count', () => {
  const result = schema.safeParse({});
  const message = describeIssues(result.error?.issues ?? []);
  assert.ok(message.endsWith('(and 4 more)'), message);
  assert.ok(message.startsWith('Street is required. Count is required.'), message);
});

test('labels split camelCase and drop id and unit suffixes', () => {
  assert.equal(fieldLabel(['purchasePriceCents']), 'Purchase price');
  assert.equal(fieldLabel(['ownerPartyId']), 'Owner');
  assert.equal(fieldLabel([]), 'This value');
});

test('an unticked confirm box reads as one plain sentence', () => {
  const confirm = z.object({ confirm: z.literal(true, 'must be confirmed') });
  const result = confirm.safeParse({ confirm: false });
  assert.ok(!result.success);
  assert.equal(describeIssues(result.error.issues), 'Tick the confirm box to continue.');
  assert.equal(fieldIssues(result.error.issues)[0]?.path, '');
  const other = z.object({ kind: z.enum(['a', 'b']) }).safeParse({ kind: 'c' });
  assert.ok(!other.success);
  assert.match(describeIssues(other.error.issues), /must be one of: a, b/);
});

test('a whole-sentence problem follows its field after a colon, a predicate follows it directly', () => {
  assert.equal(
    namedIssue('Notes', 'This looks like an account or routing number. Remove it.'),
    'Notes: this looks like an account or routing number. Remove it.',
  );
  assert.equal(namedIssue('Amount', 'must be text.'), 'Amount must be text.');
  assert.equal(lowerFirst('SBA loans only.'), 'SBA loans only.');
  const refined = z
    .object({ notes: z.string() })
    .refine(() => false, { message: 'Add notes or a follow-up', path: ['notes'] });
  const result = refined.safeParse({ notes: '' });
  assert.equal(result.success, false);
  assert.equal(describeIssues(result.error?.issues ?? []), 'Notes: add notes or a follow-up.');
});

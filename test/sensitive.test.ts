import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sensitiveReason } from '../src/domain/sensitive.ts';

function refused(texts: string[]): void {
  for (const text of texts) {
    assert.ok(sensitiveReason(text), `should refuse: ${text}`);
  }
}

function allowed(texts: string[]): void {
  for (const text of texts) {
    assert.equal(sensitiveReason(text), null, `should allow: ${text}`);
  }
}

test('bank wording is refused', () => {
  refused([
    'Our routing number is on the form',
    'ROUTING NO: see attached',
    'Routing # 021000021',
    'please send the account number',
    'Acct # on file',
    'acct. no 4455',
    'Here are the wire instructions',
    'Wiring instructions below',
    'wire transfer instructions attached',
  ]);
});

test('nine-digit and 12 to 17 digit runs are refused, ten and eleven are phones', () => {
  refused([
    'ABA 021000021 for the deposit',
    'acct 123456789012',
    'number 12345678901234567',
    '021000021',
  ]);
  allowed([
    'Call me at 5551234567',
    'Mobile 15551234567',
    'Phone: (555) 123-4567 or 555.123.4567',
    '+1 (555) 123-4567',
    'Order 12345678',
    'Reference 123456789012345678',
    'Ticket 2026-12-09-1234',
  ]);
});

test('Social Security numbers are refused by shape or by words with digits', () => {
  refused([
    'SSN is 123-45-6789',
    'her number 123-45-6789 is attached',
    'ssn: 123456789',
    'Social Security number 123 45 6789',
    'social security no. 123-45-6789',
  ]);
  allowed([
    'The Social Security Administration called',
    'SSN will be collected at the branch',
    'See the social security section on page 12',
    'Call 555-123-4567',
  ]);
});

test('a date of birth needs a keyword near a date', () => {
  refused([
    'DOB 03/14/1980',
    'dob: 3-4-80',
    'D.O.B. 1980-03-14',
    'Date of birth: March 14, 1980',
    'born on 14 March 1980',
    'born Mar 14th, 1980',
    '1980-03-14 (date of birth)',
    'Birthdate 03.14.1980',
  ]);
  allowed([
    'Meeting on 03/14/2026 at 10:00',
    'The loan closes December 9, 2026',
    'Invoice dated 2026-12-09',
    'Great to meet you, born and raised in Ohio',
    'DOB will be needed later',
    'The company was born in 1999',
    'Her birthday party is fun',
  ]);
});

test('ordinary business mail with amounts and dates passes', () => {
  allowed([
    'Invoice 4521 for $12,500.00 is due 12/31/2026',
    'We would like a $250,000 line of credit',
    'Revenue was $1,234,567,890 last year',
    'Amount: 1234567.89',
    'Suite 400, 1200 Main Street, Springfield 62704',
    'Can we meet Tuesday at 3pm to review the proposal?',
    '',
  ]);
});

test('account numbers near account words, in any grouping, are refused', () => {
  refused([
    'my account is 1234567890',
    'acct 1234567890',
    'checking 4455667788',
    'acct-123456789',
    'routing 0210-0002-1',
    '021 000 021',
    'Account: 1234 5678 9012',
    'the number 1234 5678 9012 is my account',
    'savings a/c 998877',
    'Member number 4456123',
    'Move it from checking\n\n4455667788 please',
  ]);
});

test('Social Security numbers with other separators or keywords are refused', () => {
  refused([
    '123 45 6789',
    '123.45.6789',
    '123–45–6789',
    '123‑45‑6789',
    '123 45 6789',
    'ss# 123 45 6789',
    'social: 123 45 6789',
    'SSN:\n123-45-6789',
  ]);
});

test('ordinary numbers are not refused', () => {
  allowed([
    'Call (555) 123-4567',
    'Closing on 2026-12-09',
    'Invoice INV-2026-0042 is attached',
    'The loan is $1,250,000',
    'ZIP 60601-1234',
    'Review your account in 2026',
    'Account review on 12/09/2026',
    'Your account manager is out Friday',
  ]);
});

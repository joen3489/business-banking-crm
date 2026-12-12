import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { loanDifferences } from '../src/tableau/loan-diff.ts';
import { setup, sync } from './tableau-harness.ts';

async function differencesAfterSync() {
  const demo = setup();
  await sync(demo, demo.bookId);
  await sync(demo, demo.loanId);
  return loanDifferences(demo.db, SYSTEM_SIGHT);
}

function named(found: Awaited<ReturnType<typeof differencesAfterSync>>, loanNumber: string) {
  const item = found.find((entry) => entry.loanNumber === loanNumber);
  assert.ok(item, `${loanNumber} is listed`);
  return item;
}

test('after a demo sync only the two deliberate loans differ from Tableau', async () => {
  const found = await differencesAfterSync();
  assert.deepEqual(found.map((item) => item.loanNumber).sort(), ['DL-1003', 'DL-1005']);
});

test('one loan is paid down by $120,000', async () => {
  const paid = named(await differencesAfterSync(), 'DL-1003');
  assert.ok(paid.balance);
  assert.equal(paid.balance.crmCents - paid.balance.tableauCents, 12_000_000);
  assert.equal(paid.maturity, null);
});

test('one loan matures 210 days later in Tableau', async () => {
  const later = named(await differencesAfterSync(), 'DL-1005');
  assert.ok(later.maturity);
  assert.equal(later.maturity.tableauOn, addDays(later.maturity.crmOn, 210));
  assert.equal(later.balance, null);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dateText, recencyText, stampText, zoneName } from '../src/domain/time-format.ts';

const NEW_YORK = 'America/New_York';
const NOW = new Date('2026-12-12T18:00:00.000Z');

test('timestamps show on the zone clock, with the year only when it is not this year', () => {
  assert.equal(stampText('2026-12-12T15:40:00.000Z', NOW, NEW_YORK), 'Dec 12, 10:40 AM');
  assert.equal(stampText('2025-12-12T15:40:00.000Z', NOW, NEW_YORK), 'Dec 12, 2025, 10:40 AM');
  assert.equal(stampText('2026-12-12T17:05:00.000Z', NOW, NEW_YORK), 'Dec 12, 12:05 PM');
  assert.equal(stampText('2026-12-13T05:00:00.000Z', NOW, NEW_YORK), 'Dec 13, 12:00 AM');
});

test('the same instant reads right either side of a clock change', () => {
  // Spring forward: 2026-03-08 07:00Z is 2:00 EST, and 07:00Z+1h is 3:00 EDT.
  assert.equal(stampText('2026-03-08T06:59:00.000Z', NOW, NEW_YORK), 'Mar 8, 1:59 AM');
  assert.equal(stampText('2026-03-08T07:00:00.000Z', NOW, NEW_YORK), 'Mar 8, 3:00 AM');
  // Fall back: 2026-11-01 05:30Z is 1:30 EDT, 06:30Z is 1:30 EST.
  assert.equal(stampText('2026-11-01T05:30:00.000Z', NOW, NEW_YORK), 'Nov 1, 1:30 AM');
  assert.equal(stampText('2026-11-01T06:30:00.000Z', NOW, NEW_YORK), 'Nov 1, 1:30 AM');
  assert.equal(stampText('2026-11-01T07:00:00.000Z', NOW, NEW_YORK), 'Nov 1, 2:00 AM');
  // A summer and a winter noon in UTC land on different local hours.
  assert.equal(stampText('2026-07-01T16:00:00.000Z', NOW, NEW_YORK), 'Jul 1, 12:00 PM');
  assert.equal(stampText('2026-01-01T16:00:00.000Z', NOW, NEW_YORK), 'Jan 1, 11:00 AM');
});

test('the zone is named once, without Standard or Daylight', () => {
  assert.equal(zoneName(NEW_YORK, new Date('2026-07-01T12:00:00Z')), 'Eastern');
  assert.equal(zoneName(NEW_YORK, new Date('2026-01-01T12:00:00Z')), 'Eastern');
  assert.equal(zoneName('America/Chicago', NOW), 'Central');
});

test('dates read as Dec 13, 2026 and anything else is left as given', () => {
  assert.equal(dateText('2026-12-13'), 'Dec 13, 2026');
  assert.equal(dateText(null), '');
  assert.equal(dateText('soon'), 'soon');
  assert.equal(stampText('2026-12-13', NOW, NEW_YORK), 'Dec 13, 2026');
});

test('recency counts local calendar days for a week, then stops', () => {
  const at = (stamp: string) => recencyText(stamp, NOW, NEW_YORK);
  assert.equal(at('2026-12-12T05:30:00.000Z'), 'Today');
  // 03:00Z on the 12th is the evening of the 11th in New York.
  assert.equal(at('2026-12-12T03:00:00.000Z'), 'Yesterday');
  assert.equal(at('2026-12-10T15:00:00.000Z'), '2 days ago');
  assert.equal(at('2026-12-05T15:00:00.000Z'), '7 days ago');
  assert.equal(at('2026-12-04T15:00:00.000Z'), null);
  assert.equal(at('2026-12-13T15:00:00.000Z'), null);
  assert.equal(at('2026-12-10'), null);
});

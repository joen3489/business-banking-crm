import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysBetween } from '../src/http/pages/deal-data.ts';

test('a stage entered on a New York evening counts from that local date, never as -1', () => {
  const previous = process.env.CRM_TIME_ZONE;
  process.env.CRM_TIME_ZONE = 'America/New_York';
  try {
    // 9:30 pm on December 10 in New York is already December 11 in UTC.
    assert.equal(daysBetween('2026-12-11T02:30:00.000Z', '2026-12-10'), 0);
    assert.equal(daysBetween('2026-12-11T02:30:00.000Z', '2026-12-12'), 2);
    assert.equal(daysBetween('2026-12-01', '2026-12-10'), 9);
    assert.equal(daysBetween('2026-12-12', '2026-12-10'), 0);
  } finally {
    if (previous === undefined) {
      delete process.env.CRM_TIME_ZONE;
    } else {
      process.env.CRM_TIME_ZONE = previous;
    }
  }
});

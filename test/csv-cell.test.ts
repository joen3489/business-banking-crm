import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvCell } from '../src/http/pages/widgets.ts';

test('numbers are written as they are, negatives included', () => {
  assert.equal(csvCell(-1250), '-1250');
  assert.equal(csvCell(42), '42');
});

test('text that could run as a formula is defanged', () => {
  for (const text of ['=SUM(A1)', '+1', '-2', '@cmd', '\tx', '\rx']) {
    assert.ok(csvCell(text).replace(/^"/, '').startsWith("'"), JSON.stringify(text));
  }
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
});

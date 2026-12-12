import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatTileDollars, formatWholeDollars } from '../src/money.ts';

test('management pages show whole dollars, rounded to the nearest dollar', () => {
  assert.equal(formatWholeDollars(125_050), '$1,251');
  assert.equal(formatWholeDollars(125_049), '$1,250');
  assert.equal(formatWholeDollars(0), '$0');
  assert.equal(formatWholeDollars(560_000_000), '$5,600,000');
  assert.equal(formatWholeDollars(-150_000), '-$1,500');
});

test('tiles show $K and $M', () => {
  assert.equal(formatTileDollars(90_000), '$900');
  assert.equal(formatTileDollars(950_000), '$9.5K');
  assert.equal(formatTileDollars(4_500_000), '$45K');
  assert.equal(formatTileDollars(120_000_000), '$1.2M');
  assert.equal(formatTileDollars(100_000_000), '$1M');
  assert.equal(formatTileDollars(99_990_000), '$1M');
  assert.equal(formatTileDollars(0), '$0');
});

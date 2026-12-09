import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsv, readTable } from '../src/import/csv.ts';
import { isSensitiveHeader } from '../src/import/mappings.ts';

test('parses quotes, escaped quotes, embedded commas and newlines', () => {
  const rows = parseCsv('a,b\n"x, y","say ""hi"""\n"two\nlines",z\n');
  assert.deepEqual(rows, [
    ['a', 'b'],
    ['x, y', 'say "hi"'],
    ['two\nlines', 'z'],
  ]);
});

test('reads CRLF, a byte order mark, a missing final newline and blank lines', () => {
  const rows = parseCsv('﻿a,b\r\n1,2\r\n\r\n3,4');
  assert.deepEqual(rows, [
    ['a', 'b'],
    ['1', '2'],
    ['3', '4'],
  ]);
});

test('keeps empty fields and rejects an unclosed quote', () => {
  assert.deepEqual(parseCsv('a,b,c\n,,\n'), [
    ['a', 'b', 'c'],
    ['', '', ''],
  ]);
  assert.throws(() => parseCsv('a\n"open'), /quoted field/);
});

test('readTable numbers data rows from 2 and pads short rows', () => {
  const table = readTable('h1,h2\nx\ny,z\n');
  assert.deepEqual(table.headers, ['h1', 'h2']);
  assert.deepEqual(
    table.rows.map((row) => [row.number, row.cells.h1, row.cells.h2]),
    [
      [2, 'x', ''],
      [3, 'y', 'z'],
    ],
  );
});

test('headers that look like tax, account or routing numbers are sensitive', () => {
  for (const header of ['SSN', 'Tax ID', 'tax_id', 'TIN', 'Account Number', 'Routing number']) {
    assert.equal(isSensitiveHeader(header), true, header);
  }
  for (const header of ['Company name', 'Phone', 'Industry', 'Number of employees']) {
    assert.equal(isSensitiveHeader(header), false, header);
  }
});

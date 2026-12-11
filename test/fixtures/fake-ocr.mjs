#!/usr/bin/env node
// A stand-in for Tesseract in tests: prints a card, and records how it was called.
import console from 'node:console';
import process from 'node:process';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.argv[2] === '--version') {
  console.log('fake-ocr 1.0');
  process.exit(0);
}
const note = {
  argv: process.argv.slice(2),
  lang: process.env.LANG,
  threads: process.env.OMP_THREAD_LIMIT,
};
appendFileSync(join(tmpdir(), 'crm-fake-ocr.log'), `${JSON.stringify(note)}\n`);
console.log('Wes Hartigan');
console.log('Operations Manager');
console.log('Brindle Creek Bakery');
console.log('418 Wayne Ave');
console.log('Dayton, OH 45402');
console.log('M 937-555-0177');
console.log('wes.hartigan@brindlecreekbakery.test');

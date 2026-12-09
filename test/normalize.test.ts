import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  emailDomain,
  isEmail,
  normalizeEmail,
  normalizeName,
  normalizePhone,
} from '../src/domain/normalize.ts';

test('names, emails and phones normalize the same way everywhere', () => {
  assert.equal(normalizeName('  Café  Nolan & Sons, L.L.C. '), 'cafe nolan sons l l c');
  assert.equal(normalizeEmail(' Ann.Lee+Bank@Example.COM '), 'ann.lee+bank@example.com');
  assert.equal(normalizePhone('+1 (609) 555-0142'), '6095550142');
  assert.equal(normalizePhone('609.555.0142 x12'), '609555014212');
  assert.equal(emailDomain('A@Sub.Example.org'), 'sub.example.org');
  assert.ok(isEmail('a@b.co'));
  assert.ok(!isEmail('a@b'));
});

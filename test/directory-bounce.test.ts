import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BANKER, freshDatabase, run } from './helpers.ts';

test('changing an email address clears its bounced flag; relabelling does not', () => {
  const db = freshDatabase();
  const person = run(db, BANKER, 'contact.create', {
    firstName: 'Bo',
    lastName: 'Bounce',
    email: 'bo@example.com',
  });
  const method = db.prepare('SELECT id, version FROM contact_methods').get() as {
    id: string;
    version: number;
  };
  db.prepare('UPDATE contact_methods SET bounced_at = ? WHERE id = ?').run(
    '2026-12-01T00:00:00Z',
    method.id,
  );
  run(
    db,
    BANKER,
    'contactMethod.update',
    { id: method.id, value: 'BO@example.com', label: 'work' },
    method.version,
  );
  const flag = () =>
    db.prepare('SELECT bounced_at FROM contact_methods WHERE id = ?').get(method.id)?.bounced_at;
  assert.equal(flag(), '2026-12-01T00:00:00Z', 'same address keeps the flag');
  run(
    db,
    BANKER,
    'contactMethod.update',
    { id: method.id, value: 'bo@new.example.com' },
    method.version + 1,
  );
  assert.equal(flag(), null);
  assert.ok(person.id);
});

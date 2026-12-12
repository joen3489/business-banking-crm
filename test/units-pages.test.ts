import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { ROOT_UNIT_ID } from '../src/auth/sight.ts';
import { addMember, addUnit, crawl } from './sight-harness.ts';
import { ADMIN, freshDatabase } from './helpers.ts';

async function fetchPage(db: ReturnType<typeof freshDatabase>, actor: Actor, path: string) {
  const pages = await crawl(db, actor, [path]);
  return pages[path] as { status: number; text: string };
}

test('an admin sees the teams page and the team form on the edit user page', async () => {
  const db = freshDatabase();
  addUnit(db, 'East Wing', ROOT_UNIT_ID, true);
  const teams = await fetchPage(db, ADMIN, '/admin/teams');
  assert.equal(teams.status, 200);
  assert.match(teams.text, /East Wing/);
  assert.match(teams.text, /Walled/);
  const users = await fetchPage(db, ADMIN, '/admin/users');
  const edit = /href="(\/admin\/users\/[^"/]+)">Edit/.exec(users.text)?.[1] ?? '';
  const person = await fetchPage(db, ADMIN, edit);
  assert.match(person.text, /action="\/admin\/users\/[^"]+\/team"/);
});

test('a manager and a banker get the no-access page for teams', async () => {
  const db = freshDatabase();
  const east = addUnit(db, 'East Wing', ROOT_UNIT_ID, true);
  for (const role of ['manager', 'banker'] as const) {
    const actor = addMember(db, `east-${role}`, role, east);
    const teams = await fetchPage(db, actor, '/admin/teams');
    assert.equal(teams.status, 403);
    assert.doesNotMatch(teams.text, /East Wing/);
  }
});

test('the users page shows each person’s team to managers without the change forms', async () => {
  const db = freshDatabase();
  const east = addUnit(db, 'East Wing', ROOT_UNIT_ID);
  const manager = addMember(db, 'east-manager', 'manager', east);
  const users = await fetchPage(db, manager, '/admin/users');
  assert.equal(users.status, 200);
  assert.match(users.text, /East Wing/);
  assert.doesNotMatch(users.text, /\/team"/);
});

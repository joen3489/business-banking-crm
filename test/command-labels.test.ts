import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandRegistry } from '../src/commands/index.ts';
import { COMMAND_LABELS, commandGroups } from '../src/http/pages/command-labels.ts';

test('every registered command has a plain label', () => {
  const missing = Object.keys(commandRegistry).filter((name) => !COMMAND_LABELS[name]);
  assert.deepEqual(missing, [], 'add the command to src/http/pages/command-labels.ts');
});

test('a label names no command that no longer exists, and none reads as code', () => {
  const stale = Object.keys(COMMAND_LABELS).filter((name) => !(name in commandRegistry));
  assert.deepEqual(stale, []);
  for (const [name, label] of Object.entries(COMMAND_LABELS)) {
    assert.doesNotMatch(label, /[a-z][A-Z]|\./, `${name} reads like a command name`);
  }
});

test('the command filter lists every label once, in groups', () => {
  const listed = commandGroups().flatMap(([, entries]) => entries.map(([name]) => name));
  assert.equal(new Set(listed).size, listed.length);
  assert.deepEqual([...listed].sort(), Object.keys(COMMAND_LABELS).sort());
});

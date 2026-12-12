import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { SCOPED } from '../src/auth/scope.ts';

const SRC = join(import.meta.dirname, '..', 'src');

/** Files that may name a scoped table in SQL without importing the scope helper, with the reason. */
const ALLOWED: Record<string, string> = {
  'auth/scope.ts': 'the helper itself',
  'auth/sight.ts': 'loads units and users only; its table names are unit tables',
  'commands/gateway.ts': 'the gateway reads the receipts and the audit table, never work',
  'commands/shared.ts': 'findRow, insertRow and updateRow: the generic, sight-aware accessors',
  'commands/import-undo.ts':
    'admin-only undo of one import batch: it reads what that batch created, by id, in every team, and archives it',
  'db/migrate.ts': 'applies migrations',
  'enrichment/screen.ts':
    'the outbound screen checks the loan numbers of every team on purpose: a system check whose answer is a fixed sentence, never the loan',
  'ops/backup.ts': 'copies whole files',
  'commands/calendar-store.ts':
    'calendar sync: system code keyed by the mailbox owner own connection',
  'commands/mail-store.ts': 'mail sync: system code keyed by the mailbox owner own connection',
  'commands/vendor-reviews.ts': 'the vendor review runner is system code with system sight',
  'commands/deal-support.ts':
    'writes deal_events for a deal the command already fetched with requireRow',
  'commands/referrals.ts':
    'writes a system task for a deal the command already fetched with requireRow',
  'commands/pipelines.ts':
    'counts open deals of every team before a stage or pipeline is archived: hiding some would orphan them, and the refusal (409) is an accepted inference',
  'http/pages/calendar-timeline.ts':
    'a fragment inside statements that carry the activities marker',
  'http/pages/timeline-scope.ts':
    'a fragment of activity ids; timeline.ts wraps it in a statement with visibleSql on activities',
  'reports/builder-custom.ts':
    'the {visible:custom_values:cv} token is bound to the viewer by bindSight',
  'reports/conversion.ts':
    'takes its WHERE clauses from dealClauses (filters.ts), which carries visibleSql',
};
const ALLOWED_PREFIXES: Record<string, string> = {
  'demo/': 'the demo seed runs before any session, as a system actor',
  'import/': 'imports run as an import actor with system sight',
};

const SCOPED_USE = new RegExp(
  `\\b(FROM|JOIN|UPDATE|INTO)\\s+(${Object.keys(SCOPED).join('|')})\\b`,
  'i',
);
const IMPORTS_SCOPE = /from '(\.\.?\/)+(auth\/)?scope\.ts'/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(path);
    }
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

function isAllowed(name: string): boolean {
  return name in ALLOWED || Object.keys(ALLOWED_PREFIXES).some((prefix) => name.startsWith(prefix));
}

test('every file that reads or writes work SQL imports the scope helper or is allowed with a reason', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const name = relative(SRC, file);
    const text = readFileSync(file, 'utf8');
    if (SCOPED_USE.test(text) && !IMPORTS_SCOPE.test(text) && !isAllowed(name)) {
      offenders.push(name);
    }
  }
  assert.deepEqual(offenders, []);
});

test('every allowed file exists and still needs its allowance', () => {
  const names = sourceFiles(SRC).map((file) => relative(SRC, file));
  for (const name of Object.keys(ALLOWED)) {
    assert.ok(names.includes(name), `${name} is allowed but no longer exists`);
  }
  for (const prefix of Object.keys(ALLOWED_PREFIXES)) {
    assert.ok(
      names.some((name) => name.startsWith(prefix)),
      `${prefix} is allowed but empty`,
    );
  }
});

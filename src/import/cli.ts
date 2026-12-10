import { parseArgs } from 'node:util';
import { openDatabase } from '../db/connection.ts';
import { migrate } from '../db/migrate.ts';
import { KINDS, SYSTEMS } from './mappings.ts';
import type { Kind, System } from './mappings.ts';
import { runImport } from './run.ts';

const USAGE = `Usage: npm run import -- --system hubspot|core --kind companies|contacts|memberships|deals|loans --file <path> [--commit] [--overwrite-crm-edits] [--actor <user id or entra oid>]
Without --commit this is a dry run: it records a batch and a report under data/imports and changes nothing else.`;

function oneOf<Value extends string>(
  name: string,
  value: string | undefined,
  allowed: readonly Value[],
) {
  if (!allowed.includes(value as Value)) {
    throw new Error(`--${name} must be one of: ${allowed.join(', ')}`);
  }
  return value as Value;
}

function main(): number {
  const { values } = parseArgs({
    options: {
      system: { type: 'string' },
      kind: { type: 'string' },
      file: { type: 'string' },
      actor: { type: 'string' },
      commit: { type: 'boolean', default: false },
      'overwrite-crm-edits': { type: 'boolean', default: false },
    },
  });
  const system: System = oneOf('system', values.system, SYSTEMS);
  const kind: Kind = oneOf('kind', values.kind, KINDS);
  if (!values.file || !values.actor) {
    throw new Error('--file and --actor are required');
  }
  const db = openDatabase(process.env.CRM_DB_PATH ?? 'data/crm.db');
  migrate(db);
  const result = runImport(db, {
    system,
    kind,
    file: values.file,
    commit: values.commit,
    actor: values.actor,
    overwriteCrmEdits: values['overwrite-crm-edits'],
  });
  console.log(
    JSON.stringify(
      { batchId: result.batchId, report: result.reportPath, ...result.summary },
      null,
      2,
    ),
  );
  return result.summary.errors.length ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error(USAGE);
  process.exitCode = 2;
}

import { parseArgs } from 'node:util';
import { openDatabase } from '../db/connection.ts';
import { migrate } from '../db/migrate.ts';
import { KINDS, SYSTEMS } from './mappings.ts';
import type { Kind, System } from './mappings.ts';
import { runProspectImport } from './prospects.ts';
import { runImport } from './run.ts';
import type { ImportResult } from './run.ts';

const USAGE = `Usage: npm run import -- --system hubspot|core --kind companies|contacts|memberships|deals|loans|activities|tasks --file <path> [--commit] [--leave-out-refused] [--overwrite-crm-edits] --actor <user id, entra oid or admin email>
       npm run import -- prospects <list name> <path> --as <owner email> --actor <admin> [--commit]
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

/** The column warning leads the output, so "errors 0" is never read without it; failed rows are named by path. */
function printResult(result: ImportResult): void {
  const { columnWarning } = result.summary;
  if (columnWarning) {
    console.error(`WARNING: ${columnWarning}`);
  }
  if (result.failedRowsPath) {
    console.error(`Failed rows: ${result.failedRowsPath}`);
  }
  const head = { columnWarning: columnWarning ?? null, batchId: result.batchId };
  const body = { report: result.reportPath, failedRows: result.failedRowsPath ?? null };
  console.log(JSON.stringify({ ...head, ...body, ...result.summary }, null, 2));
}

function prospects(positionals: string[], values: Record<string, string | boolean | undefined>) {
  const [, listName, file] = positionals;
  if (!listName || !file || typeof values.as !== 'string' || typeof values.actor !== 'string') {
    throw new Error('prospects needs a list name, a file, --as and --actor');
  }
  const db = openDatabase(process.env.CRM_DB_PATH ?? 'data/crm.db');
  migrate(db);
  const commit = values.commit === true;
  const result = runProspectImport(db, {
    listName,
    file,
    commit,
    actor: values.actor,
    asEmail: values.as,
  });
  printResult(result);
  return result.summary.errors.length ? 1 : 0;
}

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      as: { type: 'string' },
      system: { type: 'string' },
      kind: { type: 'string' },
      file: { type: 'string' },
      actor: { type: 'string' },
      commit: { type: 'boolean', default: false },
      'overwrite-crm-edits': { type: 'boolean', default: false },
      'leave-out-refused': { type: 'boolean', default: false },
    },
  });
  if (positionals[0] === 'prospects') {
    return prospects(positionals, values);
  }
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
    leaveOutRefused: values['leave-out-refused'],
  });
  printResult(result);
  return result.summary.errors.length ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error(USAGE);
  process.exitCode = 2;
}

import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { customColumns } from './custom-columns.ts';
import { readTable } from './csv.ts';
import { canonicalHeaders, missingColumns } from './headers.ts';
import { MAPPINGS } from './mappings.ts';
import type { Kind } from './mappings.ts';

/** The file's headers under the CRM's names, the columns that will be read, and the rest. */
export function readFile(options: { kind: Kind; file: string }, db: DatabaseSync) {
  const mapping = MAPPINGS[options.kind];
  const table = readTable(readFileSync(options.file, 'utf8'));
  const headers = canonicalHeaders(options.kind, table.headers);
  const allowed = new Set([mapping.keyHeader, ...mapping.columns.map((column) => column.header)]);
  const custom = customColumns(db, options.kind, headers, allowed);
  for (const column of custom) {
    allowed.add(column.header);
  }
  const renamed = (cells: Record<string, string>) =>
    Object.fromEntries(
      table.headers.flatMap((name, index) => {
        const header = headers[index] ?? name;
        return allowed.has(header) ? [[header, cells[name] ?? '']] : [];
      }),
    );
  const rows = table.rows.map((row) => ({ ...row, cells: renamed(row.cells) }));
  const dropped = headers.filter((name) => !allowed.has(name));
  const facts = {
    columnCount: headers.length,
    dropped,
    missing: missingColumns(options.kind, headers),
  };
  const kept = headers.filter((name) => allowed.has(name));
  return { rows, custom, facts, kept };
}

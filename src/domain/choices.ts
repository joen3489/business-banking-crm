import type { DatabaseSync } from 'node:sqlite';

/** A choice list as the code constants spell it: [value, label] pairs, in order. */
export type Vocabulary = readonly (readonly [string, string])[];

export type ChoiceRow = {
  id: string;
  list: string;
  value: string;
  label: string;
  position: number;
  locked: boolean;
  archived: boolean;
  version: number;
};

type ChoiceRecord = Omit<ChoiceRow, 'locked' | 'archived'> & {
  locked: number;
  archived_at: string | null;
};

const listNames = new Map<Vocabulary, string>();

/** Names a code constant so the helpers can find its rows in `choice_values`. */
export function defineList(name: string, vocabulary: Vocabulary): Vocabulary {
  listNames.set(vocabulary, name);
  return vocabulary;
}

export function listNameOf(vocabulary: Vocabulary): string | undefined {
  return listNames.get(vocabulary);
}

let currentDatabase: DatabaseSync | null = null;
const caches = new WeakMap<DatabaseSync, Map<string, ChoiceRow[]>>();

/** The database the vocabulary helpers read. The app and the command gateway set it; one process serves one database. */
export function useChoiceDatabase(db: DatabaseSync): void {
  currentDatabase = db;
}

/** Called by the choice commands and after any rolled-back command, so the next read sees the table. */
export function clearChoiceCache(db: DatabaseSync): void {
  caches.delete(db);
}

/** The `product` list is the product catalog (migration 0059), read like any other list. */
function productRecords(db: DatabaseSync): ChoiceRecord[] {
  try {
    return db
      .prepare(
        `SELECT id, 'product' AS list, key AS value, label, position, locked, archived_at, version
         FROM products ORDER BY position, key`,
      )
      .all() as ChoiceRecord[];
  } catch {
    return [];
  }
}

function loadAll(db: DatabaseSync): Map<string, ChoiceRow[]> {
  const byList = new Map<string, ChoiceRow[]>();
  let records: ChoiceRecord[] = [];
  try {
    records = db
      .prepare('SELECT * FROM choice_values ORDER BY list, position, value')
      .all() as ChoiceRecord[];
  } catch {
    // A database from before the table existed: the code constants apply.
  }
  records.push(...productRecords(db));
  for (const { locked, archived_at: archivedAt, ...rest } of records) {
    const rows = byList.get(rest.list) ?? [];
    rows.push({ ...rest, locked: locked === 1, archived: archivedAt !== null });
    byList.set(rest.list, rows);
  }
  return byList;
}

/** Every value of a list, archived ones included, in position order. */
export function choiceRows(db: DatabaseSync, list: string): ChoiceRow[] {
  let cache = caches.get(db);
  if (!cache) {
    cache = loadAll(db);
    caches.set(db, cache);
  }
  return cache.get(list) ?? [];
}

function stored(vocabulary: Vocabulary): ChoiceRow[] | null {
  const name = listNames.get(vocabulary);
  if (!name || !currentDatabase) {
    return null;
  }
  const rows = choiceRows(currentDatabase, name);
  return rows.length > 0 ? rows : null;
}

/** The values a form may offer or a command may accept for a new choice: active ones, in order. */
export function activeChoices(vocabulary: Vocabulary): Vocabulary {
  const rows = stored(vocabulary);
  if (!rows) {
    return vocabulary;
  }
  return rows.filter((row) => !row.archived).map((row) => [row.value, row.label] as const);
}

/** A picker's choices: the active values, plus the record's own value when it has since been archived. */
export function pickerChoices(vocabulary: Vocabulary, current?: string | null): Vocabulary {
  const active = activeChoices(vocabulary);
  const kept = current ? stored(vocabulary)?.find((row) => row.value === current) : undefined;
  if (!kept?.archived) {
    return active;
  }
  return [...active, [kept.value, `${kept.label} (archived)`] as const];
}

/** The label for a stored value, archived or not; null when the list has no such value. */
export function storedLabel(vocabulary: Vocabulary, value: string): string | null {
  const rows = stored(vocabulary);
  if (rows) {
    return rows.find((row) => row.value === value)?.label ?? null;
  }
  return vocabulary.find(([key]) => key === value)?.[1] ?? null;
}

export function isArchivedChoice(vocabulary: Vocabulary, value: string): boolean {
  return stored(vocabulary)?.find((row) => row.value === value)?.archived ?? false;
}

export type ArchivedUse = { list: string; value: string; label: string };

let collecting: ArchivedUse[] | null = null;

/** Records an archived value that passed validation; the gateway then requires the record to hold it already. */
export function noteArchivedUse(use: ArchivedUse): void {
  collecting?.push(use);
}

/** Runs a validation and returns the archived values it let through. */
export function collectArchivedUses<T>(validate: () => T): { result: T; uses: ArchivedUse[] } {
  const outer = collecting;
  const uses: ArchivedUse[] = [];
  collecting = uses;
  try {
    return { result: validate(), uses };
  } finally {
    collecting = outer;
  }
}

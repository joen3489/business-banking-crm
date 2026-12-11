import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { sensitiveReason } from '../domain/sensitive.ts';
import { isSensitiveHeader } from '../import/mappings.ts';
import { AppError } from '../errors.ts';
import { KEY_KINDS, isSensitiveKind } from '../tableau/feeds.ts';
import type { FeedRow, KeyKind } from '../tableau/feeds.ts';
import { FACT_KINDS } from '../tableau/values.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import {
  ADMIN_ONLY,
  idField,
  insertRow,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const columnInput = z.strictObject({
  source: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(60),
  kind: z.enum(FACT_KINDS),
  showCompany: z.boolean(),
  showReports: z.boolean(),
  /** The money column the meeting prep sheet counts as deposits with us; one per feed. */
  isDeposits: z.boolean().default(false),
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time like 06:15');

const feedFields = {
  name: z.string().trim().min(1).max(80),
  rmColumn: optionalText(200),
  role: z.enum(['rm_source', 'info']),
  isPrimary: z.boolean(),
  linkColumn: optionalText(200),
  linkKind: z
    .enum(['member_number', 'loan_number'])
    .nullish()
    .transform((value) => value ?? null),
  filters: z
    .array(z.strictObject({ field: z.string().trim().min(1).max(100), value: z.string().max(200) }))
    .max(10),
  syncDaily: z.boolean(),
  syncTime: time,
  skipNonWorking: z.boolean(),
  columns: z.array(columnInput).max(40),
};

const createSchema = z.strictObject({
  ...feedFields,
  viewId: z.string().trim().min(1).max(200),
  viewName: z.string().trim().min(1).max(200),
  workbookName: z.string().trim().max(200).default(''),
  viewPath: z.string().trim().max(400).default(''),
  keyColumn: z.string().trim().min(1).max(200),
  keyKind: z.enum(KEY_KINDS),
});
const updateSchema = z.strictObject({ ...feedFields, id: idField, active: z.boolean() });

type Fields = z.output<z.ZodObject<typeof feedFields>>;

/** The key of a kept column: its label as a short slug, made once and kept when the feed is edited. */
function slugOf(label: string, taken: Set<string>): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40) || 'column';
  let key = base;
  for (let n = 2; taken.has(key); n += 1) {
    key = `${base}_${n}`;
  }
  taken.add(key);
  return key;
}

/** Names an admin typed, and columns that may never be kept. */
function checkTyped(input: Fields): void {
  const typed = [input.name, ...input.columns.map((column) => column.label)];
  if (typed.some((text) => sensitiveReason(text))) {
    throw new AppError(400, 'A name or label looks like a number the CRM never stores.');
  }
  const blocked = input.columns.find((column) => isSensitiveHeader(column.source));
  if (blocked) {
    throw new AppError(
      400,
      `"${blocked.source}" looks like an account, tax ID or Social Security number and is never kept.`,
    );
  }
}

/** At most one column is the deposits column, and it holds money. */
function checkDeposits(input: Fields): void {
  const marked = input.columns.filter((column) => column.isDeposits);
  if (marked.length > 1 || marked.some((column) => column.kind !== 'money')) {
    throw new AppError(400, 'Mark one money column as the deposits column, or none.');
  }
}

/** A key, manager or link column named like an account, tax ID or Social Security number is never read. */
function checkReadHeaders(input: Fields, keyColumn: string, keyKind: KeyKind): void {
  const named = [
    ['key', isSensitiveKind(keyKind) ? null : keyColumn],
    ['manager', input.rmColumn],
    ['link', input.linkColumn],
  ] as const;
  const blocked = named.find(([, header]) => header && isSensitiveHeader(header));
  if (blocked) {
    const message = `The ${blocked[0]} column "${blocked[1]}" looks like an account, tax ID or Social Security number and is never read.`;
    throw new AppError(400, message);
  }
}

function checkFields(
  db: DatabaseSync,
  input: Fields,
  key: { column: string; kind: KeyKind },
  feedId: string | null,
) {
  const keyKind = key.kind;
  checkTyped(input);
  checkDeposits(input);
  checkReadHeaders(input, key.column, keyKind);
  if (input.role === 'rm_source' && !input.rmColumn) {
    throw new AppError(400, 'Choose the column that holds the relationship manager.');
  }
  if ((input.linkColumn === null) !== (input.linkKind === null)) {
    throw new AppError(400, 'Choose both the link column and what it holds, or neither.');
  }
  if (input.linkColumn && !isSensitiveKind(keyKind)) {
    throw new AppError(400, 'A link column is only for tax ID and account number feeds.');
  }
  const clash = db
    .prepare(
      "SELECT name FROM tableau_feeds WHERE role = 'rm_source' AND active = 1 AND key_kind = ? AND id <> ?",
    )
    .get(keyKind, feedId ?? '') as { name: string } | undefined;
  if (input.role === 'rm_source' && clash) {
    const message = `"${clash.name}" already sets relationship managers by this key. Make one of them information only.`;
    throw new AppError(409, message);
  }
}

/** The kept columns replace the feed's list; values of a column no longer kept are removed with it. */
function saveColumns(db: DatabaseSync, feedId: string, columns: Fields['columns']): void {
  const old = db
    .prepare('SELECT source_name, column_key FROM tableau_columns WHERE feed_id = ?')
    .all(feedId) as {
    source_name: string;
    column_key: string;
  }[];
  const keyOf = new Map(old.map((row) => [row.source_name, row.column_key]));
  const taken = new Set(keyOf.values());
  db.prepare('DELETE FROM tableau_columns WHERE feed_id = ?').run(feedId);
  const insert = db.prepare(
    `INSERT INTO tableau_columns (id, feed_id, source_name, column_key, label, kind, show_company, show_reports, is_deposits, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const kept: string[] = [];
  columns.forEach((column, position) => {
    const key = keyOf.get(column.source) ?? slugOf(column.label, taken);
    kept.push(key);
    insert.run(
      randomUUID(),
      feedId,
      column.source,
      key,
      column.label,
      column.kind,
      Number(column.showCompany),
      Number(column.showReports),
      Number(column.isDeposits),
      position,
    );
  });
  const marks = kept.map(() => '?').join(', ');
  db.prepare(
    `DELETE FROM client_facts WHERE feed_id = ? AND column_key NOT IN (${marks || "''"})`,
  ).run(feedId, ...kept);
}

/** Only one feed is the primary relationship manager source; ticking it for this one clears the other. */
function claimPrimary(
  db: DatabaseSync,
  feedId: string,
  wanted: boolean,
  now: string,
): AuditEntry[] {
  const others = db
    .prepare('SELECT * FROM tableau_feeds WHERE is_primary = 1 AND id <> ?')
    .all(feedId) as FeedRow[];
  const hasPrimary = db
    .prepare('SELECT 1 FROM tableau_feeds WHERE is_primary = 1 AND id <> ?')
    .get(feedId);
  if (!wanted && hasPrimary) {
    return [];
  }
  return others.map((other) => {
    updateRow(db, 'tableau_feeds', other.id, now, { is_primary: 0 });
    const after = requireRow<FeedRow>(db, 'tableau_feeds', other.id, 'Feed');
    return { recordType: 'tableau_feed', recordId: other.id, before: other, after };
  });
}

function columnsOf(input: Fields) {
  return {
    name: input.name,
    rm_column: input.rmColumn,
    role: input.role,
    link_column: input.linkColumn,
    link_kind: input.linkKind,
    filters: JSON.stringify(input.filters),
    sync_daily: Number(input.syncDaily),
    sync_time: input.syncTime,
    skip_non_working: Number(input.skipNonWorking),
  };
}

export const tableauFeedCreate = defineCommand({
  schema: createSchema,
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    checkFields(db, input, { column: input.keyColumn, kind: input.keyKind }, null);
    const first = !db.prepare('SELECT 1 FROM tableau_feeds WHERE is_primary = 1').get();
    const id = insertRow(db, 'tableau_feeds', now, {
      ...columnsOf(input),
      view_id: input.viewId,
      view_name: input.viewName,
      workbook_name: input.workbookName,
      view_path: input.viewPath,
      key_column: input.keyColumn,
      key_kind: input.keyKind,
      is_primary: input.role === 'rm_source' && first ? 1 : 0,
      created_by: actor.id,
    });
    saveColumns(db, id, input.columns);
    const outcome = reload(db, 'tableau_feeds', 'tableau_feed', id, null);
    return { ...outcome, related: input.isPrimary ? claimPrimary(db, id, true, now) : [] };
  },
});

export const tableauFeedUpdate = defineCommand({
  schema: updateSchema,
  roles: ADMIN_ONLY,
  currentVersion: versionOf('tableau_feeds'),
  handler: ({ db, input, now }) => {
    const before = requireRow<FeedRow>(db, 'tableau_feeds', input.id, 'Feed');
    checkFields(db, input, { column: before.key_column, kind: before.key_kind }, input.id);
    const primary = input.role === 'rm_source' && input.isPrimary;
    updateRow(db, 'tableau_feeds', input.id, now, {
      ...columnsOf(input),
      active: Number(input.active),
      is_primary: input.role === 'rm_source' ? Number(before.is_primary === 1 || primary) : 0,
    });
    saveColumns(db, input.id, input.columns);
    const related = primary ? claimPrimary(db, input.id, true, now) : [];
    return { ...reload(db, 'tableau_feeds', 'tableau_feed', input.id, before), related };
  },
});

type ReportRow = Row & {
  feed_id: string;
  key_text: string;
  key_display: string;
  company_id: string | null;
};

/** An admin says which client an unmatched report row is about; the matcher remembers it. */
export const tableauRowLink = defineCommand({
  schema: z.strictObject({ rowId: idField, companyId: idField }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    const row = requireRow<ReportRow>(db, 'tableau_rows', input.rowId, 'Report row');
    if (row.company_id) {
      throw new AppError(409, 'That row already belongs to a client.');
    }
    requireRow<Row>(db, 'companies', input.companyId, 'Company');
    const feed = requireRow<FeedRow>(db, 'tableau_feeds', row.feed_id, 'Feed');
    const last4 = isSensitiveKind(feed.key_kind) ? row.key_display.slice(-4) : '';
    const taken = db
      .prepare('SELECT 1 FROM tableau_key_links WHERE kind = ? AND key_value = ?')
      .get(feed.key_kind, row.key_text);
    if (taken) {
      throw new AppError(409, 'That key is already linked to a client.');
    }
    const id = randomUUID();
    db.prepare(
      `INSERT INTO tableau_key_links (id, kind, key_value, last4, company_id, feed_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, feed.key_kind, row.key_text, last4, input.companyId, feed.id, actor.id, now);
    db.prepare(
      "UPDATE tableau_rows SET company_id = ?, row_sha = '', version = version + 1, updated_at = ? WHERE id = ?",
    ).run(input.companyId, now, row.id);
    const after = {
      kind: feed.key_kind,
      key: row.key_display,
      companyId: input.companyId,
      feedId: feed.id,
    };
    return {
      recordType: 'tableau_key_link',
      recordId: id,
      before: null,
      after,
      result: { id, version: 1 },
    };
  },
});

export const tableauFeedCommands: CommandRegistry = {
  'tableauFeed.create': tableauFeedCreate,
  'tableauFeed.update': tableauFeedUpdate,
  'tableauRow.link': tableauRowLink,
};

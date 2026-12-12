import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { RECORD_TYPES, SCOPED, visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { seenUserIds } from './pages/user-pickers.ts';
import { localInputToUtc } from '../domain/time-zone.ts';
import type { AuditRow } from './pages/record-changes.ts';
import { likePattern } from './pages/filters.ts';

export type AuditFilters = {
  from: string;
  to: string;
  user: string;
  type: string;
  q: string;
  field: string;
  command: string;
  view: string;
};

export type AuditEntry = AuditRow & {
  id: number;
  actor_role: string;
  record_type: string;
  record_id: string;
};

/** Fields a reviewer asks about by name; a name may cover several columns. */
export const FIELD_CHOICES: Record<string, { label: string; columns: string[] }> = {
  owner: { label: 'Owner', columns: ['owner_id'] },
  stage: { label: 'Stage', columns: ['stage_id', 'status'] },
  amount: {
    label: 'Amount',
    columns: ['amount_cents', 'requested_amount_cents', 'closed_amount_cents'],
  },
  rate: { label: 'Rate', columns: ['rate_bps'] },
  closeDate: { label: 'Expected close date', columns: ['expected_close_on'] },
  team: { label: 'Team', columns: ['unit_id', 'segregated'] },
  role: { label: 'Role', columns: ['role'] },
};

export const VIEWS: [value: string, label: string][] = [
  ['exports', 'Exports only'],
  ['admin', 'Admin actions'],
];

/** Mailbox and personal-setting records are for their owner and admins, never the audit report's analysts. */
const PRIVATE_TYPES = [
  'mail_connection',
  'mail_exclusion',
  'mail_message',
  'mail_sync_page',
  'mail_housekeeping',
  'user_preference',
  'saved_view',
  'calendar_problem',
  'calendar_sync',
];

export function filtersFrom(params: URLSearchParams): AuditFilters {
  const get = (name: string) => (params.get(name) ?? '').trim();
  return {
    from: get('from'),
    to: get('to'),
    user: get('user'),
    type: get('type'),
    q: get('q'),
    field: get('field'),
    command: get('command'),
    view: get('view'),
  };
}

const IS_DATE = /^\d{4}-\d{2}-\d{2}$/;

type Clauses = { where: string[]; params: string[] };

function dateClauses(filters: AuditFilters, found: Clauses): void {
  if (IS_DATE.test(filters.from)) {
    found.where.push('l.at >= ?');
    found.params.push(localInputToUtc(`${filters.from}T00:00`));
  }
  if (IS_DATE.test(filters.to)) {
    const next = new Date(Date.parse(`${filters.to}T00:00:00Z`) + 86_400_000);
    found.where.push('l.at < ?');
    found.params.push(localInputToUtc(`${next.toISOString().slice(0, 10)}T00:00`));
  }
}

/** A column counts as changed when the after image has it and the before image holds another value. */
function fieldClause(columns: string[]): string {
  const marks = columns.map(() => '?').join(', ');
  return `EXISTS (SELECT 1 FROM json_each(COALESCE(l.after_json, '{}')) a
    WHERE a.key IN (${marks}) AND NOT EXISTS (
      SELECT 1 FROM json_each(COALESCE(l.before_json, '{}')) b
      WHERE b.key = a.key AND b.type = a.type AND b.value IS a.value))`;
}

function matchClauses(filters: AuditFilters, found: Clauses): void {
  const exact: [string, string][] = [
    [filters.user, 'l.actor_id = ?'],
    [filters.type, 'l.record_type = ?'],
    [filters.command, 'l.command = ?'],
  ];
  for (const [value, sql] of exact) {
    if (value) {
      found.where.push(sql);
      found.params.push(value);
    }
  }
  if (filters.q) {
    const like = likePattern(filters.q);
    found.where.push(
      `(l.record_id = ? OR l.after_json LIKE ? ESCAPE '\\' OR l.before_json LIKE ? ESCAPE '\\')`,
    );
    found.params.push(filters.q, like, like);
  }
  const choice = FIELD_CHOICES[filters.field];
  if (choice) {
    found.where.push(fieldClause(choice.columns));
    found.params.push(...choice.columns);
  }
  if (filters.view === 'exports') {
    found.where.push("l.command = 'export.csv'");
  }
  if (filters.view === 'admin') {
    found.where.push("l.actor_role = 'admin'");
  }
}

function quoted(values: string[]): string {
  return values.map((value) => `'${value.replaceAll("'", "''")}'`).join(', ');
}

/** Users whose home team the viewer cannot see; none when the viewer sees every team. */
function hiddenUserIds(db: DatabaseSync, sight: Sight): string[] {
  if (sight.all) {
    return [];
  }
  const seen = seenUserIds(db, sight);
  const everyone = db.prepare('SELECT id FROM users').all() as { id: string }[];
  return everyone.map((user) => user.id).filter((id) => !seen.has(id));
}

/** Names and activity of people in walled teams stay out of the report, whatever the record type. */
function actorClause(hidden: string[]): string {
  return hidden.length > 0 ? `l.actor_id NOT IN (${quoted(hidden)})` : '1 = 1';
}

/**
 * What a non-admin may see: unscoped types, and work records only while their team is in sight.
 * A row that no longer exists, or a child with no id of its own, cannot be checked and is left out.
 */
function sightClause(db: DatabaseSync, actor: Actor): string {
  if (actor.role === 'admin') {
    return '1 = 1';
  }
  const sight = sightOf(db, actor);
  const scoped = Object.entries(RECORD_TYPES).filter(([, table]) => table !== null) as [
    string,
    string,
  ][];
  const checkable = scoped.filter(([, table]) => {
    const scope = SCOPED[table];
    return scope && (scope.kind === 'stamped' || scope.hasId);
  });
  const visible = checkable.map(
    ([type, table]) =>
      `(l.record_type = '${type}' AND l.record_id IN
        (SELECT sx.id FROM ${table} sx WHERE ${visibleSql(sight, table, 'sx')}))`,
  );
  const open = `l.record_type NOT IN (${quoted([...scoped.map(([type]) => type), ...PRIVATE_TYPES])})`;
  return `(${[open, ...visible].join(' OR ')}) AND ${actorClause(hiddenUserIds(db, sight))}`;
}

function build(db: DatabaseSync, actor: Actor, filters: AuditFilters): Clauses {
  const found: Clauses = { where: [sightClause(db, actor)], params: [] };
  dateClauses(filters, found);
  matchClauses(filters, found);
  return found;
}

const COLUMNS = `l.id, l.at, l.actor_id, l.actor_role, u.display_name AS actor_name, l.command,
  l.record_type, l.record_id, l.before_json, l.after_json`;

/** One page of matching entries (newest first) and the total. `page` null returns every match. */
export function queryAudit(
  db: DatabaseSync,
  actor: Actor,
  filters: AuditFilters,
  page: { number: number; size: number } | null,
): { rows: AuditEntry[]; total: number } {
  const { where, params } = build(db, actor, filters);
  const from = `FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id WHERE ${where.join(' AND ')}`;
  const total = (db.prepare(`SELECT count(*) AS n ${from}`).get(...params) as { n: number }).n;
  const limit = page ? `LIMIT ${page.size} OFFSET ${(page.number - 1) * page.size}` : '';
  const rows = db
    .prepare(`SELECT ${COLUMNS} ${from} ORDER BY l.id DESC ${limit}`)
    .all(...params) as AuditEntry[];
  return { rows, total };
}

export function auditFilterChoices(
  db: DatabaseSync,
  actor: Actor,
): {
  types: string[];
  commands: string[];
  users: [id: string, name: string][];
} {
  const column = (name: string) =>
    (
      db.prepare(`SELECT DISTINCT ${name} AS v FROM audit_log ORDER BY ${name}`).all() as {
        v: string;
      }[]
    ).map((row) => row.v);
  const users = db
    .prepare(
      `SELECT DISTINCT l.actor_id AS id, COALESCE(u.display_name, l.actor_id) AS name
       FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id ORDER BY name COLLATE NOCASE`,
    )
    .all() as { id: string; name: string }[];
  const hidden = new Set(actor.role === 'admin' ? [] : hiddenUserIds(db, sightOf(db, actor)));
  return {
    types: column('record_type'),
    commands: column('command'),
    users: users.filter((row) => !hidden.has(row.id)).map((row) => [row.id, row.name]),
  };
}

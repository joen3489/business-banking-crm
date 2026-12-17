import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import type { Sight } from './sight.ts';
import { homeUnitOf, unitVisible } from './sight.ts';

/** How a table of work gets its unit: its own `unit_id`, or the row of a parent it hangs from. */
type Parent = {
  table: string;
  column: string;
  /** For polymorphic tables: the parent applies only when `column` holds `value`. */
  when?: { column: string; value: string };
};
type Scope = { kind: 'stamped' } | { kind: 'derived'; parents: Parent[]; hasId: boolean };

const derived = (column: string, table: string, hasId = true): Scope => ({
  kind: 'derived',
  parents: [{ table, column }],
  hasId,
});

/** Every table of work. Tables not listed here are the shared directory and settings. */
export const SCOPED: Record<string, Scope> = {
  deals: { kind: 'stamped' },
  loans: { kind: 'stamped' },
  activities: { kind: 'stamped' },
  tasks: { kind: 'stamped' },
  prospect_lists: { kind: 'stamped' },
  sequences: { kind: 'stamped' },
  sequence_enrollments: { kind: 'stamped' },
  record_folders: { kind: 'stamped' },
  deal_contacts: derived('deal_id', 'deals', false),
  deal_events: derived('deal_id', 'deals'),
  deal_vendors: derived('deal_id', 'deals'),
  deal_requests: derived('deal_id', 'deals'),
  loan_guarantors: derived('loan_id', 'loans'),
  loan_ticklers: derived('loan_id', 'loans'),
  activity_links: derived('activity_id', 'activities'),
  calendar_events: derived('activity_id', 'activities'),
  activity_notices: derived('activity_id', 'activities'),
  prospect_entries: derived('list_id', 'prospect_lists'),
  sequence_steps: derived('sequence_id', 'sequences'),
  sequence_sends: derived('enrollment_id', 'sequence_enrollments'),
  folder_shares: derived('record_folder_id', 'record_folders'),
  folder_copies: derived('record_folder_id', 'record_folders'),
  custom_values: {
    kind: 'derived',
    hasId: false,
    parents: [
      { table: 'deals', column: 'record_id', when: { column: 'object', value: 'deal' } },
      { table: 'loans', column: 'record_id', when: { column: 'object', value: 'loan' } },
    ],
  },
};

export function isScoped(table: string): boolean {
  return Object.hasOwn(SCOPED, table);
}

/** Marks SQL keyed by a parent id that the caller already passed through `requireVisible`. */
export const SIGHT_CHECKED = '/*sight:checked*/';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/i;

function unitList(sight: Sight): string {
  for (const id of sight.unitIds) {
    if (!UUID.test(id)) {
      throw new Error(`Unit id is not a UUID: ${id}`);
    }
  }
  return sight.unitIds.map((id) => `'${id}'`).join(', ');
}

function textLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** A logged email stays visible to the user whose own mailbox holds it, whatever unit it sits in. */
function ownMailboxSql(sight: Sight, alias: string): string {
  const user = textLiteral(sight.userId);
  return `(${alias}.kind = 'email' AND (${alias}.created_by = ${user}
    OR EXISTS (SELECT 1 FROM mail_sightings own_s
      JOIN mail_connections own_c ON own_c.id = own_s.connection_id
      WHERE own_s.message_id = ${alias}.mail_message_id AND own_c.user_id = ${user})))`;
}

/** A deal, loan, activity or task archived by an import undo is out of every list, count and page. */
const ARCHIVABLE = new Set(['deals', 'loans', 'activities', 'tasks']);

function stampedSql(sight: Sight, table: string, alias: string): string {
  const live = ARCHIVABLE.has(table) ? ` AND ${alias}.archived_at IS NULL` : '';
  if (sight.all) {
    return `1 = 1${live}`;
  }
  const units = sight.unitIds.length > 0 ? `${alias}.unit_id IN (${unitList(sight)})` : '0 = 1';
  return table === 'activities'
    ? `(${units} OR ${ownMailboxSql(sight, alias)})${live}`
    : `${units}${live}`;
}

function parentSql(sight: Sight, parent: Parent, alias: string): string {
  const inner = `EXISTS (SELECT 1 FROM ${parent.table} sight_parent
    WHERE sight_parent.id = ${alias}.${parent.column}
      AND ${stampedSql(sight, parent.table, 'sight_parent')})`;
  if (!parent.when) {
    return inner;
  }
  return `(${alias}.${parent.when.column} = '${parent.when.value}' AND ${inner})`;
}

/** Rows whose parent column is NULL, or whose polymorphic kind is not work, belong to no unit. */
function derivedSql(
  sight: Sight,
  scope: Extract<Scope, { kind: 'derived' }>,
  alias: string,
): string {
  if (sight.all) {
    return '1 = 1';
  }
  const clauses = scope.parents.map((parent) => parentSql(sight, parent, alias));
  const when = scope.parents[0]?.when;
  if (when) {
    const kinds = scope.parents.map((parent) => `'${parent.when?.value ?? ''}'`).join(', ');
    clauses.push(`${alias}.${when.column} NOT IN (${kinds})`);
  }
  return `(${clauses.join(' OR ')})`;
}

/**
 * The one SQL fragment that decides whether a row of a scoped table is visible. It has no `?`
 * parameters, so it can sit in a WHERE, a JOIN condition, a SELECT-list subquery or a builder
 * `from` string without disturbing parameter order. `alias` is how the query names the table
 * (pass the table name when it has no alias). Unscoped tables are refused, so a typo cannot pass.
 */
export function visibleSql(sight: Sight, table: string, alias: string): string {
  const scope = SCOPED[table];
  if (!scope || !IDENTIFIER.test(alias)) {
    throw new Error(`visibleSql: ${table} is not a scoped table, or ${alias} is not a name`);
  }
  const body =
    scope.kind === 'stamped' ? stampedSql(sight, table, alias) : derivedSql(sight, scope, alias);
  return `/*sight:${table}*/ ${body}`;
}

/** Whether a row with this `id` exists in a scoped table and the sight may see it. */
export function canSee(db: DatabaseSync, sight: Sight, table: string, id: string): boolean {
  const scope = SCOPED[table];
  if (!scope || (scope.kind === 'derived' && !scope.hasId)) {
    throw new Error(`canSee: ${table} has no row id to look up; check its parent instead`);
  }
  const sql = `SELECT 1 FROM ${table} sight_row WHERE sight_row.id = ? AND ${visibleSql(sight, table, 'sight_row')}`;
  return db.prepare(sql).get(id) !== undefined;
}

/** The row, or a 404 saying `<label> not found`: a hidden record is indistinguishable from a missing one. */
export function requireVisible<T>(
  db: DatabaseSync,
  sight: Sight,
  table: string,
  id: string,
  label: string,
): T {
  const scope = SCOPED[table];
  if (!scope || (scope.kind === 'derived' && !scope.hasId)) {
    throw new Error(`requireVisible: ${table} has no row id to look up; check its parent instead`);
  }
  const sql = `SELECT sight_row.* FROM ${table} sight_row
    WHERE sight_row.id = ? AND ${visibleSql(sight, table, 'sight_row')}`;
  const row = db.prepare(sql).get(id) as T | undefined;
  if (!row) {
    throw new AppError(404, `${label} not found`);
  }
  return row;
}

/** Manager-only actions on work: 403 when the row's unit is outside the manager's own line. */
export function requireManages(sight: Sight, unitId: string): void {
  if (sight.manages !== 'all' && !sight.manages.includes(unitId)) {
    throw new AppError(403, 'That work belongs to a team you do not manage');
  }
}

/** A user's home unit (the root when they have no row). */
export function unitOfUser(db: DatabaseSync, userId: string): string {
  return homeUnitOf(db, userId);
}

let ambient: Sight | undefined;

/** The sight of the command now running, set by the gateway. Reads outside a command have none. */
export function ambientSight(): Sight | undefined {
  return ambient;
}

/** Runs `action` with `sight` as the ambient sight, restoring the previous one afterwards. */
export function withAmbientSight<T>(sight: Sight, action: () => T): T {
  const previous = ambient;
  ambient = sight;
  try {
    return action();
  } finally {
    ambient = previous;
  }
}

/**
 * Every record type a command audits, mapped to the scoped table it lives in, or `null` for the
 * shared directory and settings. A new command that audits a new type adds a line here.
 */
export const RECORD_TYPES: Record<string, string | null> = {
  deal: 'deals',
  loan: 'loans',
  activity: 'activities',
  task: 'tasks',
  prospect_list: 'prospect_lists',
  sequence: 'sequences',
  sequence_enrollment: 'sequence_enrollments',
  record_folder: 'record_folders',
  deal_contact: 'deal_contacts',
  deal_vendor: 'deal_vendors',
  deal_request: 'deal_requests',
  activity_notice: 'activity_notices',
  favorite: null,
  promise_sweep: null,
  loan_guarantor: 'loan_guarantors',
  loan_tickler: 'loan_ticklers',
  loan_settings: null,
  concentration_limit: null,
  activity_link: 'activity_links',
  calendar_event: 'calendar_events',
  prospect_entry: 'prospect_entries',
  sequence_step: 'sequence_steps',
  sequence_send: 'sequence_sends',
  folder_share: 'folder_shares',
  folder_copy: 'folder_copies',
  access_settings: null,
  retention_schedule: null,
  access_review: null,
  after_meeting_save: null,
  relationship_review: null,
  dashboard: null,
  dashboard_tile: null,
  import_batch: null,
  export: null,
  branch: null,
  calendar_problem: null,
  calendar_sync: null,
  choice_value: null,
  company: null,
  company_contact: null,
  company_relation: null,
  company_team: null,
  holding_column: null,
  tier_cadence: null,
  contact: null,
  contact_method: null,
  custom_field: null,
  email_template: null,
  call_template: null,
  event: null,
  forecast_snapshot: null,
  goal: null,
  holiday: null,
  holiday_calendar: null,
  import_mapping: null,
  library_settings: null,
  mail_connection: null,
  mail_exclusion: null,
  mail_housekeeping: null,
  record_view: null,
  sign_in_event: null,
  mail_message: null,
  mail_unlogged: null,
  mail_sync_page: null,
  mail_unlogged_fill: null,
  membership: null,
  pipeline: null,
  product: null,
  pipeline_stage: null,
  stage_requirement: null,
  stage_task_template: null,
  referral_source: null,
  saved_report: null,
  saved_view: null,
  unit: null,
  unit_link: null,
  user: null,
  user_preference: null,
  digest_preference: null,
  digest_send: null,
  vendor: null,
  vendor_review_sweep: null,
  tableau_feed: null,
  tableau_run: null,
  tableau_rm_map: null,
  tableau_key_link: null,
  enrichment_lookup: null,
  enrichment_run: null,
  company_profile_fact: null,
  company_rm_source: null,
};

type Snapshot = Record<string, unknown> | null | undefined;

/**
 * A row this command deleted cannot be looked up afterwards. Its handler read it through `findRow`
 * or `requireRow` under the ambient sight before deleting it, so the backstop accepts it.
 */
function canSeeOrGone(db: DatabaseSync, sight: Sight, table: string, id: string): boolean {
  const present = db.prepare(`SELECT ${SIGHT_CHECKED} 1 FROM ${table} WHERE id = ?`).get(id);
  return present === undefined || canSee(db, sight, table, id);
}

function visibleSnapshot(
  db: DatabaseSync,
  sight: Sight,
  table: string,
  id: string,
  row: Snapshot,
): boolean {
  const scope = SCOPED[table];
  if (!row || !scope) {
    return true;
  }
  if (scope.kind === 'stamped') {
    return typeof row.unit_id === 'string'
      ? unitVisible(sight, row.unit_id)
      : canSeeOrGone(db, sight, table, id);
  }
  return derivedSnapshotVisible(db, sight, scope, row);
}

/** A derived snapshot must name its parent; one that does not is treated as not visible. */
function derivedSnapshotVisible(
  db: DatabaseSync,
  sight: Sight,
  scope: Extract<Scope, { kind: 'derived' }>,
  row: Record<string, unknown>,
): boolean {
  const parent = scope.parents.find(
    (each) => !each.when || row[each.when.column] === each.when.value,
  );
  if (!parent) {
    // A polymorphic row whose kind is not work belongs to no unit.
    const kind = scope.parents[0]?.when?.column;
    return kind !== undefined && typeof row[kind] === 'string';
  }
  const parentId = row[parent.column];
  return typeof parentId === 'string' && canSeeOrGone(db, sight, parent.table, parentId);
}

type Audited = { recordType: string; recordId: string; before: unknown; after: unknown };

/**
 * The gateway's backstop after a handler: a scoped record the actor could not see before the command
 * (and, unless it hands work off, afterwards) rolls the command back as a 404. Types not listed in
 * `RECORD_TYPES` are treated as unscoped; the scan in test/scope.test.ts keeps the list complete.
 */
export function assertOutcomeVisible(
  db: DatabaseSync,
  sight: Sight,
  outcome: Audited & { related?: Audited[] },
  handsOff: boolean,
): void {
  if (sight.all) {
    return;
  }
  for (const entry of [outcome, ...(outcome.related ?? [])]) {
    const table = RECORD_TYPES[entry.recordType];
    if (!table) {
      continue;
    }
    const check = (row: unknown) =>
      visibleSnapshot(db, sight, table, entry.recordId, row as Snapshot);
    if (!check(entry.before) || (!handsOff && !check(entry.after))) {
      throw new AppError(404, 'Record not found');
    }
  }
}

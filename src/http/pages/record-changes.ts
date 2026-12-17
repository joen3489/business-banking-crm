import { ACTOR_JOIN_SQL, ACTOR_NAME_SQL } from '../audit-actor-sql.ts';
import type { DatabaseSync } from 'node:sqlite';
import { canSee } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { stampText } from '../../domain/time-format.ts';
import { formatCents, formatWholeDollars } from '../../money.ts';
import { currentPagePath } from '../form-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, dealPath, loanPath } from '../paths.ts';
import { customChangeReader } from './custom-changes.ts';
import type { CustomChangeReader } from './custom-changes.ts';
import { card, words } from './layout-widgets.ts';
import { redactForm } from './redact.ts';
import { openedTaskLines, writeKey } from './stage-task-changes.ts';
import type { RecordPanel } from './panels.ts';
import { changeTabs, mayReadViewers, viewedByCard } from './record-viewers.ts';
import { whenTag, zoneNote } from './when.ts';

const RECENT_LIMIT = 25;
const ALL_LIMIT = 200;
const MAX_VALUE_LENGTH = 80;
/** Fields never shown: bookkeeping, and anything that could carry mail text. */
const SKIPPED = new Set([
  'id',
  'version',
  'created_at',
  'updated_at',
  'created_by',
  'stage_entered_at',
  'subject',
  'body',
  'body_text',
  'body_preview',
  'snippet',
]);
/** Bookkeeping that means nothing to a reader: lease tokens, hashes, keys, versions and the like. */
const PLUMBING =
  /(token|lease|hash|sha256|nonce|_key$|fingerprint|cursor|etag|secret|sealed|version)/;
const LOOKUPS: Record<string, [table: string, column: string]> = {
  owner_id: ['users', 'display_name'],
  stage_id: ['pipeline_stages', 'name'],
  company_id: ['companies', 'legal_name'],
  pipeline_id: ['pipelines', 'name'],
  primary_contact_id: ['contacts', 'display_name'],
  referral_source_id: ['referral_sources', 'name'],
  do_not_email_by: ['users', 'display_name'],
};
const LABELS: Record<string, string> = {
  owner_id: 'Owner',
  stage_id: 'Stage',
  do_not_email_at: 'Do not email since',
  do_not_email_by: 'Marked Do not email by',
  do_not_email_note: 'Do not email note',
};
const SYSTEM_ACTORS: [prefix: string, name: string][] = [
  ['system:mail', 'Outlook'],
  ['outlook', 'Outlook'],
  ['system:concept', 'Concept intake'],
  ['import', 'Import'],
  ['system:', 'System'],
];

type RecordType = 'company' | 'contact' | 'deal' | 'loan';
export type AuditRow = {
  at: string;
  actor_id: string;
  actor_name: string | null;
  command: string;
  before_json: string | null;
  after_json: string | null;
};
type Fields = Record<string, unknown>;

function isShown(field: string): boolean {
  if (field.startsWith('custom:')) {
    return true;
  }
  if (SKIPPED.has(field) || field.endsWith('_json') || PLUMBING.test(field)) {
    return false;
  }
  return !field.endsWith('_id') || field in LOOKUPS;
}

function labelOf(field: string): string {
  const plain = field.replace(/_(id|cents|bps|on|at)$/, '');
  return LABELS[field] ?? words(plain);
}

function actorName(row: AuditRow): string {
  if (row.actor_name) {
    return row.actor_name;
  }
  return systemActorName(row.actor_id);
}

/** A readable name for a system actor id such as `import:…` or `system:mail`. */
export function systemActorName(actorId: string): string {
  return SYSTEM_ACTORS.find(([prefix]) => actorId.startsWith(prefix))?.[1] ?? actorId;
}

export type Names = Map<string, string>;

function nameKey(field: string, id: string): string {
  return `${field}:${id}`;
}

/** The lookup fields of an audit row's before and after images, with the ids they hold. */
function referencedIds(row: AuditRow): [field: string, id: string][] {
  const found: [string, string][] = [];
  for (const image of [parse(row.before_json), parse(row.after_json)]) {
    for (const field of Object.keys(LOOKUPS)) {
      const value = image?.[field];
      if (value !== null && value !== undefined && value !== '') {
        found.push([field, String(value)]);
      }
    }
  }
  return found;
}

/** Resolves every referenced name with one IN (…) query per lookup field. */
export function loadNames(db: DatabaseSync, rows: AuditRow[]): Names {
  const idsByField = new Map<string, Set<string>>();
  for (const [field, id] of rows.flatMap(referencedIds)) {
    idsByField.set(field, (idsByField.get(field) ?? new Set()).add(id));
  }
  const names: Names = new Map();
  for (const [field, ids] of idsByField) {
    const [table, column] = LOOKUPS[field]!;
    const marks = [...ids].map(() => '?').join(', ');
    const found = db
      .prepare(`SELECT id, ${column} AS name FROM ${table} WHERE id IN (${marks})`)
      .all(...ids) as { id: string; name: string }[];
    for (const row of found) {
      names.set(nameKey(field, row.id), row.name);
    }
  }
  return names;
}

/** An ISO date or UTC timestamp as stored; nothing looser, so "Term 2" stays text. */
const STORED_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function plainValue(field: string, value: unknown): string {
  if (typeof value === 'number' && field.endsWith('_cents')) {
    // Loan balances keep their cents; every other amount is whole dollars.
    return field.includes('balance') ? formatCents(value) : formatWholeDollars(value);
  }
  if (typeof value === 'string' && STORED_DATE.test(value)) {
    // A date or time reads as everywhere else: "Dec 9, 2026" or "Dec 16, 8:59 PM".
    return stampText(value);
  }
  if (typeof value === 'number' && field.endsWith('_bps')) {
    return `${value / 100}%`;
  }
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text;
}

function valueText(names: Names, field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return 'none';
  }
  return field in LOOKUPS
    ? (names.get(nameKey(field, String(value))) ?? 'removed record')
    : plainValue(field, value);
}

function parse(json: string | null): Fields | null {
  return json ? (JSON.parse(json) as Fields) : null;
}

/** "Label: old → new" for each shown field that differs. */
export function diffLines(names: Names, custom: CustomChangeReader, row: AuditRow): string[] {
  const before = parse(row.before_json);
  const after = parse(row.after_json);
  if (!before || !after) {
    return [];
  }
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changed = fields.filter(
    (field) => isShown(field) && JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  );
  return changed.map((field) => {
    if (custom.isCustom(field)) {
      return `${custom.label(field)}: ${custom.text(field, before[field])} → ${custom.text(field, after[field])}`;
    }
    const was = valueText(names, field, before[field]);
    return `${labelOf(field)}: ${was} → ${valueText(names, field, after[field])}`;
  });
}

function summaryOf(row: AuditRow): string {
  if (!row.before_json) {
    return 'Created';
  }
  return row.after_json ? 'Changed' : 'Removed';
}

function rowHtml(
  names: Names,
  custom: CustomChangeReader,
  row: AuditRow,
  extra: string[] = [],
): SafeHtml {
  const lines = [...diffLines(names, custom, row), ...extra].map((line) => html`<li>${line}</li>`);
  return html`<li class="change-row">
    <span class="sub">${whenTag(row.at)} · ${actorName(row)}</span>
    <strong>${summaryOf(row)}</strong>
    ${
      lines.length
        ? html`<ul class="change-fields">
            ${lines}
          </ul>`
        : ''
    }
  </li>`;
}

/**
 * The record's recent audit entries as field changes. Only the four record types are read, so
 * mail tables never appear, and fields that could carry mail text are never shown.
 */
export function changesCard(
  db: DatabaseSync,
  record: { type: RecordType; id: string; path: string },
  showAll: boolean,
  redact: SafeHtml | '' = '',
  tabs: SafeHtml | '' = '',
): SafeHtml {
  const limit = showAll ? ALL_LIMIT : RECENT_LIMIT;
  const rows = db
    .prepare(
      `SELECT l.at, l.actor_id, ${ACTOR_NAME_SQL} AS actor_name, l.command, l.before_json,
         l.after_json
       FROM audit_log l ${ACTOR_JOIN_SQL}
       WHERE l.record_type = ? AND l.record_id = ? ORDER BY l.id DESC LIMIT ${limit + 1}`,
    )
    .all(record.type, record.id) as AuditRow[];
  const shown = rows.slice(0, limit);
  const names = loadNames(db, shown);
  const custom = customChangeReader(db);
  const opened = record.type === 'deal' ? openedTaskLines(db, record.id) : new Map();
  // One write can leave two rows on the deal (its fields, then its custom values): list once.
  const items = shown.map((row) => {
    const extra = opened.get(writeKey(row));
    opened.delete(writeKey(row));
    return rowHtml(names, custom, row, extra);
  });
  const more =
    !showAll && rows.length > limit
      ? html`<p><a href="${record.path}?changes=all#changes">Show all</a></p>`
      : '';
  const list = items.length
    ? html`<ul class="changes">
        ${items}
      </ul>`
    : html`<p class="muted">No changes yet.</p>`;
  return card(
    'Changes',
    html`<div id="changes">
      ${tabs}
      <p class="sub">${zoneNote()}</p>
      ${list} ${more} ${redact}
    </div>`,
  );
}

const WORK_TABLES: Partial<Record<RecordType, string>> = { deal: 'deals', loan: 'loans' };

function panelFor(type: RecordType, pathOf: (id: string) => string): RecordPanel {
  return (db, actor, recordId) => {
    // Deal and loan changes belong to their team; the shared directory's are open to everyone.
    const work = WORK_TABLES[type];
    if (work && !canSee(db, sightOf(db, actor), work, recordId)) {
      return '';
    }
    const query = new URL(currentPagePath() ?? '/', 'http://local').searchParams;
    const showAll = query.get('changes') === 'all';
    const redact = redactForm(db, actor, type, recordId);
    const record = { type, id: recordId, path: pathOf(recordId) };
    if (!mayReadViewers(actor)) {
      return changesCard(db, record, showAll, redact);
    }
    return query.get('changes') === 'viewed'
      ? viewedByCard(db, actor, record)
      : changesCard(db, record, showAll, redact, changeTabs(record.path, 'changes'));
  };
}

export const companyChangesPanel = panelFor('company', companyPath);
export const contactChangesPanel = panelFor('contact', contactPath);
export const dealChangesPanel = panelFor('deal', dealPath);
export const loanChangesPanel = panelFor('loan', loanPath);

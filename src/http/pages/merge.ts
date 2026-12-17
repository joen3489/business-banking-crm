import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { differingFields, survivorLacks } from '../../commands/merge-fields.ts';
import type { MergeField } from '../../commands/merge-fields.ts';
import type { Move } from '../../commands/merge-moves.ts';
import { countLinks, hasHiddenLinks } from '../../commands/merge-moves.ts';
import { openRelationshipsOf } from '../../commands/merge-relationships.ts';
import { AppError } from '../../errors.ts';
import { formatWholeDollars } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { configuredDateOf } from '../../dates.ts';
import { groupMembersOf } from './duplicates-data.ts';
import { sourceText } from './duplicates.ts';
import type { Candidate } from './duplicates-data.ts';
import { dateTag } from './when.ts';
import { formParts, table } from './widgets.ts';
import { card, pageHeader } from './layout-widgets.ts';

/** What differs between the two company or contact records, drawn by one set of pages. */
export type MergeKind = {
  type: 'company' | 'contact';
  table: 'companies' | 'contacts';
  plural: string;
  nameColumn: string;
  path: (id: string, suffix?: string) => string;
  fields: readonly MergeField[];
  moves: readonly Move[];
};

type Row = Record<string, unknown> & { id: string; version: number };

export function loadRow(db: DatabaseSync, kind: MergeKind, id: string): Row {
  const row = db.prepare(`SELECT * FROM ${kind.table} WHERE id = ?`).get(id) as Row | undefined;
  if (!row) {
    throw new AppError(404, `${kind.type === 'company' ? 'Company' : 'Contact'} not found`);
  }
  return row;
}

const nameOf = (kind: MergeKind, row: Row): string => String(row[kind.nameColumn]);

function lookup(db: DatabaseSync, field: MergeField, value: unknown): string {
  if (field.ref === 'user') {
    const user = db
      .prepare('SELECT display_name AS name FROM users WHERE id = ?')
      .get(String(value));
    return (user as { name: string } | undefined)?.name ?? '';
  }
  const branch = db.prepare('SELECT name FROM branches WHERE id = ?').get(String(value));
  return (branch as { name: string } | undefined)?.name ?? '';
}

function shownValue(db: DatabaseSync, field: MergeField, row: Row): string {
  const value = row[field.columns[field.shown ?? 0] ?? ''];
  if (value === null || value === undefined || value === '') {
    return '(empty)';
  }
  if (field.ref) {
    return lookup(db, field, value);
  }
  return field.key === 'revenue' ? formatWholeDollars(Number(value)) : String(value);
}

function radio(name: string, value: string, checked: boolean, text: string): SafeHtml {
  return html`<label class="choice"
    ><input type="radio" name="${name}" value="${value}" ${checked ? html`checked` : ''} />
    ${text}</label
  >`;
}

function fieldRow(db: DatabaseSync, field: MergeField, survivor: Row, loser: Row): SafeHtml {
  const name = `take_${field.key}`;
  const other = survivorLacks(field, survivor, loser);
  return html`<tr>
    <td>${field.label}</td>
    <td>${radio(name, 'survivor', !other, shownValue(db, field, survivor))}</td>
    <td>${radio(name, 'loser', other, shownValue(db, field, loser))}</td>
  </tr>`;
}

function movingCard(kind: MergeKind, loser: Row, db: DatabaseSync): SafeHtml {
  const counts = countLinks(db, kind.moves, loser.id);
  const items = kind.moves
    .filter((move) => (counts[`${move.table}.${move.column}`] ?? 0) > 0)
    .map(
      (move) =>
        html`<li>${counts[`${move.table}.${move.column}`]} ${move.label.toLowerCase()}</li>`,
    );
  const body = items.length
    ? html`<ul>
        ${items}
      </ul>`
    : html`<p>Nothing is linked to it.</p>`;
  return card(`Moves to the kept record`, html`${body}`);
}

/** Relationships on both companies: the merge keeps every one open on the kept company. */
function relationshipNotice(db: DatabaseSync, actor: Actor, kind: MergeKind, ids: string[]) {
  if (kind.type !== 'company') {
    return '';
  }
  const pair = [ids[0] ?? '', ids[1] ?? ''] as const;
  const found = openRelationshipsOf(db, sightOf(db, actor), pair);
  if (found.length < 2) {
    return '';
  }
  const lines = found.map(
    (deal) =>
      html`<li>
        <a href="/deals/${deal.id}">${deal.name}</a> (${deal.pipeline_name}: ${deal.stage_name},
        ${deal.owner_name ?? 'Unassigned'})
      </li>`,
  );
  return html`<div class="notice" role="status">
    <p>These relationships all stay open on the kept company:</p>
    <ul>
      ${lines}
    </ul>
  </div>`;
}

/** Step 2: every difference, with a choice for each, and what will move. */
export function mergePreviewPage(
  db: DatabaseSync,
  actor: Actor,
  kind: MergeKind,
  ids: { survivor: string; loser: string },
): SafeHtml {
  const survivor = loadRow(db, kind, ids.survivor);
  const loser = loadRow(db, kind, ids.loser);
  const sight = sightOf(db, actor);
  const hidden = [ids.survivor, ids.loser].some((id) => hasHiddenLinks(db, sight, kind.moves, id));
  const title = `Merge ${nameOf(kind, loser)} into ${nameOf(kind, survivor)}`;
  const note = hidden
    ? html`<p class="notice" role="alert">
        Part of one record belongs to a team you cannot see, so an admin has to merge it.
      </p>`
    : '';
  const differing = differingFields(kind.fields, survivor, loser);
  const rows = differing.map((field) => fieldRow(db, field, survivor, loser));
  const action = kind.path(ids.loser, '/merge');
  const parts = formParts(action, [], survivor.version);
  const headers = ['Field', 'Keep', 'Take from the other'];
  const button = hidden
    ? ''
    : html`<div class="actions"><button type="submit" class="primary">Merge</button></div>`;
  return layout(
    title,
    html`${pageHeader(title, `${nameOf(kind, loser)} is archived and points to the kept record. It can be undone for 7 days.`)}
      ${note} ${relationshipNotice(db, actor, kind, [ids.survivor, ids.loser])}
      <form method="post" action="${action}">
        ${parts.hidden}<input type="hidden" name="survivorId" value="${ids.survivor}" />
        ${card('Choose what to keep', table(headers, rows, 'The records match in every field.'))}
        ${movingCard(kind, loser, db)} ${button}
      </form>`,
  );
}

type Match = { id: string; name: string; city: string | null };

function matchesFor(db: DatabaseSync, kind: MergeKind, loser: Row, query: string): Match[] {
  const sql = `SELECT id, ${kind.nameColumn} AS name, city FROM ${kind.table}
    WHERE archived_at IS NULL AND id <> ? AND (name_normalized = ? OR ${kind.nameColumn} LIKE ?)
    ORDER BY ${kind.nameColumn} COLLATE NOCASE LIMIT 20`;
  const text = String(loser.name_normalized);
  return db.prepare(sql).all(loser.id, text, `%${query.replace(/[%_]/g, '')}%`) as Match[];
}

/** One record of the duplicate group as a choice, with what tells the twins apart. */
function groupChoice(member: Candidate, checked: boolean): SafeHtml {
  const deals = `${member.openDeals} open deal${member.openDeals === 1 ? '' : 's'}`;
  return html`<tr>
    <td>
      <label class="choice"
        ><input
          type="radio"
          name="into"
          value="${member.id}"
          required
          ${checked ? html`checked` : ''}
        />
        ${member.name}</label
      >
    </td>
    <td>${member.owner ?? 'Unowned'}</td>
    <td>${deals}</td>
    <td>${dateTag(configuredDateOf(member.createdAt))}</td>
    <td>${sourceText(member.source)}</td>
  </tr>`;
}

/** The other records of the duplicate group, first; the only twin is chosen already. */
function groupCard(kind: MergeKind, id: string, members: Candidate[]): SafeHtml {
  const rows = members.map((member) => groupChoice(member, members.length === 1));
  const headers = ['Record', 'Owner', 'Open deals', 'Created', 'Source'];
  const title = kind.type === 'company' ? 'Same name' : 'Shares an email';
  return card(
    title,
    html`<form method="get" action="${kind.path(id, '/merge')}">
      ${table(headers, rows, '')}
      <div class="actions"><button type="submit" class="primary">Continue</button></div>
    </form>`,
  );
}

/** The search form, and its results once there is something to list (`null`: none asked for). */
function searchCard(kind: MergeKind, id: string, matches: Match[] | null, query: string) {
  const items = (matches ?? []).map(
    (match) =>
      html`<li>
        <a href="${kind.path(id, '/merge')}?into=${encodeURIComponent(match.id)}">${match.name}</a>
        ${match.city ? `(${match.city})` : ''}
      </li>`,
  );
  const none = matches ? html`<p>No other ${kind.plural} match.</p>` : html``;
  const list = items.length
    ? html`<ul>
        ${items}
      </ul>`
    : none;
  const search = html`<form method="get" action="${kind.path(id, '/merge')}">
    <label>Search by name <input type="search" name="q" value="${query}" maxlength="100" /></label>
    <button type="submit">Search</button>
  </form>`;
  return card('Find another record to keep', html`${search}${list}`);
}

/**
 * Step 1: choose the record to keep. The other records of its duplicate group come first, with
 * owner, open deals, created date and source; a search finds any other record.
 */
export function mergePickerPage(
  db: DatabaseSync,
  actor: Actor,
  kind: MergeKind,
  id: string,
  query: string,
): SafeHtml {
  const loser = loadRow(db, kind, id);
  const group = groupMembersOf(db, actor, kind.type, id);
  const searched = query !== '' || group.length === 0;
  const matches = searched ? matchesFor(db, kind, loser, query) : [];
  const title = `Merge ${nameOf(kind, loser)} into…`;
  return layout(
    title,
    html`${pageHeader(title, 'Choose the record to keep. The next step shows what will change.')}
    ${group.length ? groupCard(kind, id, group) : ''}
    ${searchCard(kind, id, searched ? matches : null, query)}`,
  );
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { requireVisible } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { mayChangeList, mayViewList } from '../../commands/prospect-lists.ts';
import type { ProspectListRow } from '../../commands/prospect-lists.ts';
import { configuredDateOf, configuredToday } from '../../dates.ts';
import { CONTACT_DAY_CHOICES, daysSinceContact } from '../../domain/last-contact.ts';
import {
  COMPANY_ROLES,
  ENTITY_TYPES,
  PROSPECT_STATUSES,
  REFERRAL_KINDS,
  labelOf,
} from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, referralSourcePath } from '../paths.ts';
import { card, csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import { entryFilters, listEntries } from './prospect-data.ts';
import type { EntryFilters, EntryRow } from './prospect-data.ts';
import { prospectActions } from './prospect-actions.ts';
import { relationshipFlag } from './prospect-flag.ts';
import { entryEnrollForm, entryPickBox } from './sequence-enroll.ts';
import { bulkLookupLink } from './enrichment-bulk.ts';
import { csvQuery, pageOf, pager } from './paging.ts';
import { addDetails, breadcrumb, longDate, recordIdentity, recordTitle } from './record-layout.ts';
import {
  csvResult,
  filterActions,
  formParts,
  postForm,
  selectField,
  table,
  textAreaField,
  textField,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

const DUE: Option[] = [
  ['overdue', 'Overdue'],
  ['today', 'Due today or earlier'],
  ['week', 'Due in the next 7 days'],
];
const SHOW: Option[] = [
  ['contacted-week', 'Contacted in the last 7 days'],
  ['converted-month', 'Converted this month'],
];
const SORTS: Option[] = [
  ['name', 'Name'],
  ['last', 'Last contacted (longest ago first)'],
  ['follow-up', 'Next follow-up'],
];

export function listPath(id: string, suffix = ''): string {
  return `/prospecting/${encodeURIComponent(id)}${suffix}`;
}

/** The list a request names: 404 when its team is hidden, 403 to someone who may not open it. */
export function viewableList(db: DatabaseSync, actor: Actor, id: string): ProspectListRow {
  const sight = sightOf(db, actor);
  const list = requireVisible<ProspectListRow>(db, sight, 'prospect_lists', id, 'Prospect list');
  if (!mayViewList(sight, actor, list)) {
    throw new AppError(403, 'This list belongs to another banker');
  }
  return list;
}

function filterForm(filters: EntryFilters): SafeHtml {
  const days: Option[] = CONTACT_DAY_CHOICES.map((n) => [String(n), `${n} days`]);
  return html`<form class="filters" method="get">
    ${selectField('Status', 'status', vocabOptions(PROSPECT_STATUSES), filters.status, 'Any')}
    ${selectField('Not contacted in', 'days', days, String(filters.days || ''), 'Any')}
    ${selectField('Follow-up', 'due', DUE, filters.due, 'Any')}
    ${selectField('Show', 'show', SHOW, filters.show, 'All')}
    ${selectField('Contact role', 'role', vocabOptions(COMPANY_ROLES), filters.role, 'Any')}
    ${selectField('Company type', 'type', vocabOptions(ENTITY_TYPES), filters.type, 'Any')}
    ${selectField('Sort by', 'sort', SORTS, filters.sort)} ${filterActions()}
  </form>`;
}

function typeCell(entry: EntryRow): SafeHtml {
  if (entry.referral_source_id) {
    return html`Referral source
      <span class="sub">${labelOf(REFERRAL_KINDS, entry.referral_kind)}</span>`;
  }
  if (entry.contact_id) {
    const roles = (entry.roles ?? '')
      .split(',')
      .filter(Boolean)
      .map((role) => labelOf(COMPANY_ROLES, role))
      .join(', ');
    return html`Contact ${roles ? html`<span class="sub">${roles}</span>` : ''}`;
  }
  return html`Company
  ${entry.entity_type ? html`<span class="sub">${labelOf(ENTITY_TYPES, entry.entity_type)}</span>` : ''}`;
}

function followUpCell(entry: EntryRow, today: string): SafeHtml {
  if (!entry.next_follow_up) {
    return html``;
  }
  const overdue = entry.next_follow_up < today ? pill('Overdue', 'bad') : '';
  return html`${longDate(entry.next_follow_up)} ${overdue}`;
}

function lastCell(entry: EntryRow): SafeHtml {
  return entry.last_contact ? html`${longDate(configuredDateOf(entry.last_contact))}` : html`Never`;
}

function dealLink(entry: EntryRow): SafeHtml {
  if (entry.status !== 'converted' || !entry.deal_company_id) {
    return html``;
  }
  return html`<a
      class="button small"
      href="/deals/new?companyId=${encodeURIComponent(entry.deal_company_id)}"
      >Create a deal</a
    >
    <a class="button small" href="${companyPath(entry.deal_company_id, '/relationship')}"
      >Start relationship</a
    >`;
}

function statusForm(list: ProspectListRow, entry: EntryRow): SafeHtml {
  const action = listPath(list.id, `/entries/${encodeURIComponent(entry.id)}/status`);
  const parts = formParts(action, [], entry.version);
  const choices = vocabOptions(PROSPECT_STATUSES, entry.status).map(
    ([value, text]) =>
      html`<option value="${value}" ${value === entry.status ? 'selected' : ''}>${text}</option>`,
  );
  const selectId = `status-${entry.id}`;
  return html`<form class="inline-form" method="post" action="${action}">
    ${parts.hidden}
    <label class="visually-hidden" for="${selectId}">Status</label>
    <select id="${selectId}" name="status">
      ${choices}
    </select>
    <button type="submit" class="primary small">Save</button>
  </form>`;
}

function statusCell(list: ProspectListRow, entry: EntryRow, writable: boolean): SafeHtml {
  if (!writable) {
    return html`${labelOf(PROSPECT_STATUSES, entry.status)}`;
  }
  return html`<div class="status-line">${statusForm(list, entry)}${dealLink(entry)}</div>`;
}

function entryPath(entry: EntryRow): string {
  if (entry.referral_source_id) {
    return referralSourcePath(entry.referral_source_id);
  }
  return entry.contact_id ? contactPath(entry.contact_id) : companyPath(entry.company_id!);
}

function noContactNote(entry: EntryRow): string {
  return entry.contact_id || entry.referral_source_id ? '' : 'No contact yet';
}

function entryRow(
  list: ProspectListRow,
  entry: EntryRow,
  writable: boolean,
  today: string,
  canEmail: boolean,
  pick = false,
  flag: SafeHtml | string = '',
) {
  const path = entryPath(entry);
  const days = daysSinceContact(entry.last_contact, today);
  return html`<tr>
    ${pick ? (entry.referral_source_id ? html`<td></td>` : entryPickBox(entry.id, entry.name)) : ''}
    <td class="prospect-name">${recordIdentity(path, entry.name, noContactNote(entry))} ${flag}</td>
    <td>${typeCell(entry)}</td>
    <td class="prospect-status">${statusCell(list, entry, writable)}</td>
    <td>${followUpCell(entry, today)}</td>
    <td>${lastCell(entry)}</td>
    <td>${days ?? ''}</td>
    <td class="prospect-note" title="${entry.note ?? ''}">${entry.note ?? ''}</td>
    ${writable ? html`<td class="prospect-actions">${prospectActions(list, entry, canEmail)}</td>` : ''}
  </tr>`;
}

const HEADERS = ['Name', 'Type', 'Status', 'Next follow-up', 'Last contacted', 'Days', 'Note'];

function restoreCard(list: ProspectListRow): SafeHtml {
  return card(
    'This list is archived',
    html`<p class="sub">Restore it to add entries and change them again.</p>
      ${postForm(listPath(list.id, '/restore'), 'Restore', [], list.version)}`,
  );
}

function manageCard(list: ProspectListRow): SafeHtml {
  const rename = addDetails({
    id: 'rename-list',
    summary: 'Rename or describe',
    formAction: listPath(list.id, '/rename'),
    body: html`${postForm(
      listPath(list.id, '/rename'),
      'Save',
      [
        textField('Name', 'name', list.name, { required: true, max: 120 }),
        textAreaField('Description', 'description', list.description ?? '', 1000),
      ],
      list.version,
    )}`,
  });
  return card(
    'This list',
    html`${rename}${postForm(listPath(list.id, '/archive'), 'Archive', [], list.version)}`,
  );
}

/** The query of the "Look up these companies" link: this list, with the filters it is showing. */
function lookupQuery(listId: string, params: URLSearchParams): string {
  const query = new URLSearchParams(params);
  query.delete('page');
  query.set('source', 'list');
  query.set('list', listId);
  return query.toString();
}

export function prospectListPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  url: URL,
  canEmail = false,
): SafeHtml {
  const list = viewableList(db, actor, id);
  const today = configuredToday();
  const filters = entryFilters(url.searchParams);
  const sight = sightOf(db, actor);
  const writable = mayChangeList(sight, actor, list) && !list.archived_at;
  const all = listEntries(db, list.id, filters, today, sight);
  const slice = pageOf(all, url.searchParams);
  const enroll =
    canEmail && writable ? entryEnrollForm(db, actor, list.id, url.searchParams, all.length) : '';
  const rows = slice.rows.map((entry) =>
    entryRow(
      list,
      entry,
      writable,
      today,
      canEmail,
      enroll !== '',
      relationshipFlag(db, actor, entry.deal_company_id),
    ),
  );
  const base = writable ? [...HEADERS, ''] : HEADERS;
  const headers = enroll !== '' ? ['', ...base] : base;
  const csv = csvButton(`${listPath(list.id, '/csv')}${csvQuery(url.searchParams)}`);
  const lookup = bulkLookupLink(actor, lookupQuery(list.id, url.searchParams));
  const owner = db.prepare('SELECT display_name FROM users WHERE id = ?').get(list.owner_user_id);
  const subtitle = `${(owner as { display_name: string }).display_name}${list.description ? `. ${list.description}` : ''}`;
  const archivedPill = list.archived_at ? pill('Archived', 'warn') : undefined;
  return layout(
    recordTitle('Prospect list', list.name),
    html`${breadcrumb('Prospecting', '/prospecting', list.name)}
    ${pageHeader(list.name, subtitle, [csv, lookup], archivedPill)}
    ${listCard(
      html`${enroll}${table(headers, rows, 'No entries match.')}${pager(slice, url.searchParams)}`,
      filterForm(filters),
    )}
    ${manageCards(mayChangeList(sight, actor, list), list)}`,
  );
}

/** Rename and Archive for an active list; Restore for an archived one. Only for who may change it. */
function manageCards(allowed: boolean, list: ProspectListRow): SafeHtml | '' {
  if (!allowed) {
    return '';
  }
  return list.archived_at ? restoreCard(list) : manageCard(list);
}

export function prospectListCsv(db: DatabaseSync, actor: Actor, id: string, url: URL) {
  const list = viewableList(db, actor, id);
  const today = configuredToday();
  const sight = sightOf(db, actor);
  const filters = entryFilters(url.searchParams);
  const rows = listEntries(db, list.id, filters, today, sight).map((entry) => [
    entry.name,
    entry.referral_source_id ? 'Referral source' : entry.contact_id ? 'Contact' : 'Company',
    labelOf(PROSPECT_STATUSES, entry.status),
    entry.next_follow_up,
    entry.last_contact ? configuredDateOf(entry.last_contact) : null,
    daysSinceContact(entry.last_contact, today),
    entry.note,
  ]);
  const header = ['Name', 'Type', 'Status', 'Next follow-up', 'Last contacted', 'Days', 'Note'];
  return csvResult(`${list.name}.csv`, [header, ...rows]);
}

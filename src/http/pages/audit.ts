import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { localTimeText } from '../../domain/time-zone.ts';
import { whenTag, zoneNote } from './when.ts';
import {
  FIELD_CHOICES,
  PEOPLE_ONLY,
  VIEWS,
  VIEW_COMMAND,
  auditFilterChoices,
  filtersFrom,
  queryAudit,
} from '../audit-data.ts';
import type { AuditEntry, AuditFilters } from '../audit-data.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import {
  companyPath,
  contactPath,
  dealPath,
  loanPath,
  referralSourcePath,
  taskPath,
} from '../paths.ts';
import { readableChange } from './audit-labels.ts';
import { commandGroups, commandLabel } from './command-labels.ts';
import { customChangeReader } from './custom-changes.ts';
import { csvButton, listCard, pageHeader, words } from './layout-widgets.ts';
import { PAGE_SIZE, csvQuery, pager } from './paging.ts';
import type { PageSlice } from './paging.ts';
import { diffLines, loadNames, systemActorName } from './record-changes.ts';
import { dateField, filterActions, selectField, table, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

const RECORD_PATHS: Record<string, (id: string) => string> = {
  company: companyPath,
  contact: contactPath,
  deal: dealPath,
  loan: loanPath,
  task: taskPath,
  referral_source: referralSourcePath,
};
const NAME_KEYS = ['legal_name', 'display_name', 'name', 'title', 'loan_number', 'label'];

function image(json: string | null): Record<string, unknown> | null {
  return json ? (JSON.parse(json) as Record<string, unknown>) : null;
}

/** A readable name for the record from its stored image, else its type and short id. */
export function recordName(entry: AuditEntry): string {
  const found = image(entry.after_json) ?? image(entry.before_json) ?? {};
  const key = NAME_KEYS.find((name) => typeof found[name] === 'string' && found[name] !== '');
  return key ? String(found[key]) : `${words(entry.record_type)} ${entry.record_id.slice(0, 8)}`;
}

function who(entry: AuditEntry): string {
  return entry.actor_name ?? systemActorName(entry.actor_id);
}

type Described = { sentence: string | null; lines: string[] };

function describe(db: DatabaseSync, entries: AuditEntry[]): Map<number, Described> {
  const names = loadNames(db, entries);
  const custom = customChangeReader(db);
  return new Map(
    entries.map((entry) => [
      entry.id,
      { sentence: readableChange(db, entry), lines: diffLines(names, custom, entry) },
    ]),
  );
}

function recordCell(entry: AuditEntry): SafeHtml {
  const path = RECORD_PATHS[entry.record_type]?.(entry.record_id);
  const name = entry.record_type === 'export' ? entry.record_id : recordName(entry);
  const label = html`${name} <span class="sub">${words(entry.record_type)}</span>`;
  return path ? html`<a href="${path}">${label}</a>` : label;
}

function exportText(entry: AuditEntry): SafeHtml {
  const after = image(entry.after_json) ?? {};
  const filters = after.filters ? `, filters ${String(after.filters)}` : '';
  return html`Downloaded ${String(after.rowCount)} rows${filters}`;
}

function changeCell(entry: AuditEntry, found: Described | undefined): SafeHtml {
  if (entry.command === 'export.csv') {
    return exportText(entry);
  }
  if (entry.command === VIEW_COMMAND) {
    return html`Opened the page`;
  }
  if (found?.sentence) {
    return html`${found.sentence}`;
  }
  const lines = (found?.lines ?? []).map((line) => html`<li>${line}</li>`);
  const summary = entry.before_json ? (entry.after_json ? '' : 'Removed') : 'Created';
  return html`${summary}${
    lines.length
      ? html`<ul class="change-fields">
          ${lines}
        </ul>`
      : ''
  }`;
}

function entryRow(entry: AuditEntry, found: Described | undefined): SafeHtml {
  return html`<tr>
    <td>${whenTag(entry.at)}</td>
    <td>${who(entry)} <span class="sub">${entry.actor_role}</span></td>
    <td>${commandLabel(entry.command)}</td>
    <td>${recordCell(entry)}</td>
    <td>${changeCell(entry, found)}</td>
  </tr>`;
}

function typeOptions(types: string[]): Option[] {
  return types.map((type) => [type, words(type)]);
}

/** What was done, in plain words, grouped; the stored command name is the value. */
function commandSelect(selected: string, offered: string[] | null): SafeHtml {
  const shown = commandGroups()
    .map(([group, entries]): [string, typeof entries] => [
      group,
      entries.filter(([command]) => offered === null || offered.includes(command)),
    ])
    .filter(([, entries]) => entries.length > 0);
  const groups = shown.map(
    ([group, entries]) =>
      html`<optgroup label="${group}">
        ${entries.map(
          ([command, label]) =>
            html`<option value="${command}" ${command === selected ? 'selected' : ''}>
              ${label}
            </option>`,
        )}
      </optgroup>`,
  );
  return html`<label
    >What was done
    <select name="command">
      <option value="">Anything</option>
      ${groups}
    </select></label
  >`;
}

function filterForm(db: DatabaseSync, actor: Actor, filters: AuditFilters): SafeHtml {
  const choices = auditFilterChoices(db, actor);
  const fields: Option[] = Object.entries(FIELD_CHOICES).map(([key, { label }]) => [key, label]);
  return html`<form class="filters" method="get" action="/admin/audit">
    ${selectField('Show', 'view', VIEWS, filters.view, PEOPLE_ONLY)}
    ${dateField('From', 'from', filters.from)} ${dateField('To', 'to', filters.to)}
    ${selectField('User', 'user', choices.users, filters.user, 'Everyone')}
    ${selectField('Record type', 'type', typeOptions(choices.types), filters.type, 'All types')}
    ${textField('Record id or name', 'q', filters.q, { max: 100 })}
    ${selectField('Field changed', 'field', fields, filters.field, 'Any field')}
    ${commandSelect(filters.command, choices.commands)} ${filterActions()}
  </form>`;
}

export function auditPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const params = url.searchParams;
  const asked = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const filters = filtersFrom(params);
  const found = queryAudit(db, actor, filters, { number: asked, size: PAGE_SIZE });
  const pages = Math.max(1, Math.ceil(found.total / PAGE_SIZE));
  const first = found.rows.length ? (asked - 1) * PAGE_SIZE + 1 : 0;
  const slice: PageSlice<AuditEntry> = {
    rows: found.rows,
    page: Math.min(asked, pages),
    pages,
    total: found.total,
    first,
    last: first ? first + found.rows.length - 1 : 0,
  };
  const described = describe(db, found.rows);
  const rows = found.rows.map((entry) => entryRow(entry, described.get(entry.id)));
  const headers = ['When', 'Who', 'What was done', 'Record', 'Change'];
  return layout(
    'Audit report',
    html`${pageHeader(
      'Audit report',
      html`Every change and CSV download by people, newest first. ${zoneNote()}`,
      [csvButton(`/admin/audit.csv${csvQuery(params)}`)],
    )}
    ${listCard(
      html`${table(headers, rows, 'No entries match.')}${pager(slice, params)}`,
      filterForm(db, actor, filters),
    )}`,
  );
}

export function auditCsv(db: DatabaseSync, actor: Actor, url: URL): string[][] {
  const { rows } = queryAudit(db, actor, filtersFrom(url.searchParams), null);
  const described = describe(db, rows);
  const body = rows.map((entry) => {
    const found = described.get(entry.id);
    const change = found?.sentence ?? found?.lines.join('; ') ?? '';
    return [
      localTimeText(entry.at),
      who(entry),
      entry.actor_role,
      commandLabel(entry.command),
      entry.record_type,
      entry.record_type === 'export' ? entry.record_id : recordName(entry),
      entry.record_id,
      change,
      entry.command,
    ];
  });
  return [
    [
      'When',
      'Who',
      'Role',
      'Command',
      'Record type',
      'Record',
      'Record id',
      'Change',
      'Command code',
    ],
    ...body,
  ];
}

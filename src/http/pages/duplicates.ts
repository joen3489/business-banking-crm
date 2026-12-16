import { configuredDateOf } from '../../dates.ts';
import { dateTag } from './when.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { canMergeSome, duplicateGroups } from './duplicates-data.ts';
import type { Candidate, Group, Kind } from './duplicates-data.ts';
import { breadcrumb } from './record-layout.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { table } from './widgets.ts';

const PATHS = { company: companyPath, contact: contactPath };
const LINKS_HEADER = { company: 'People', contact: 'Companies' };

/** The import file a record came from, by name, or "Typed in". */
export function sourceText(source: string | null): string {
  return source ? (source.split(/[\\/]/).pop() ?? source) : 'Typed in';
}

function memberRow(kind: Kind, member: Candidate, others: number): SafeHtml {
  const merge =
    others > 0 && member.mergeable
      ? html`<a class="button small" href="${PATHS[kind](member.id, '/merge')}">Merge into…</a>`
      : '';
  return html`<tr>
    <td><a href="${PATHS[kind](member.id)}">${member.name}</a></td>
    <td>${member.owner ?? 'Unowned'}</td>
    <td>${member.city ?? ''}</td>
    <td>${member.deals}</td>
    <td>${member.links}</td>
    <td>${member.loans}</td>
    <td>${member.membership ? `Member ${member.membership}` : 'Not a member'}</td>
    <td>${dateTag(configuredDateOf(member.createdAt))}</td>
    <td>${sourceText(member.source)}</td>
    <td>${merge}</td>
  </tr>`;
}

function groupTable(kind: Kind, group: Group): SafeHtml {
  const headers = ['Name', 'Owner', 'City', 'Deals', LINKS_HEADER[kind], 'Loans', 'Membership'];
  const rows = group.members.map((member) => memberRow(kind, member, group.members.length - 1));
  return html`<h3>${group.key}</h3>
    ${table([...headers, 'Created', 'Source', ''], rows, 'Nothing here.', [3, 4, 5])}`;
}

function groupCard(kind: Kind, title: string, groups: Group[], empty: string): SafeHtml {
  const body = groups.length
    ? groups.map((group) => groupTable(kind, group))
    : html`<p>${empty}</p>`;
  return card(title, html`${body}`);
}

export function duplicatesPage(db: DatabaseSync, actor: Actor): SafeHtml {
  const subtitle =
    'Listed for review. Nothing is merged unless a person chooses to, and a merge can be undone for 7 days.';
  return layout(
    'Possible duplicates',
    html`${breadcrumb('Companies', '/companies', 'Possible duplicates')}
    ${pageHeader('Possible duplicates', subtitle)}
    ${groupCard('company', 'Companies with the same name', duplicateGroups(db, actor, 'company'), 'No duplicate company names.')}
    ${groupCard('contact', 'People sharing an email', duplicateGroups(db, actor, 'contact'), 'No shared emails.')}`,
  );
}

/** The "Possible duplicates" button on the Companies and Contacts lists: admins always, managers when they could merge. */
export function duplicatesLink(db: DatabaseSync, actor: Actor, kind: Kind): SafeHtml {
  const shown = actor.role === 'admin' || canMergeSome(db, actor, kind);
  return shown
    ? html`<a class="button small" href="/companies/duplicates">Possible duplicates</a>`
    : html``;
}

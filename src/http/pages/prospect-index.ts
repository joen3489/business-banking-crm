import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { PROSPECT_STATUSES, labelOf } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { listCard, pageHeader, pill } from './layout-widgets.ts';
import { listsFor, statusCounts } from './prospect-data.ts';
import type { ProspectListSummary } from './prospect-data.ts';
import { addDetails, recordIdentity } from './record-layout.ts';
import { mayChangeList } from '../../commands/prospect-lists.ts';
import { canWrite, isManager } from './directory-widgets.ts';
import { postForm, table, textAreaField, textField, userOptions, selectField } from './widgets.ts';

const STATUS_ORDER = PROSPECT_STATUSES.map(([value]) => value);

function countsText(counts: Map<string, number> | undefined): SafeHtml {
  const present = [...(counts ?? [])].sort(
    ([left], [right]) => STATUS_ORDER.indexOf(left) - STATUS_ORDER.indexOf(right),
  );
  if (present.length === 0) {
    return html`<span class="muted">No entries yet</span>`;
  }
  return html`${present.map(
    ([status, count]) =>
      html`<span class="status-count"
        >${labelOf(PROSPECT_STATUSES, status)} <strong>${count}</strong></span
      >`,
  )}`;
}

function restoreButton(list: ProspectListSummary, actor: Actor): SafeHtml {
  if (!list.archived_at || !mayChangeList(actor, list)) {
    return html``;
  }
  return postForm(
    `/prospecting/${encodeURIComponent(list.id)}/restore`,
    'Restore',
    [],
    list.version,
    {
      small: true,
    },
  );
}

function listRow(
  list: ProspectListSummary,
  counts: Map<string, Map<string, number>>,
  showOwner: boolean,
  actor: Actor,
): SafeHtml {
  const archived = list.archived_at ? pill('Archived', 'warn') : '';
  return html`<tr>
    <td>
      ${recordIdentity(`/prospecting/${encodeURIComponent(list.id)}`, list.name, list.description ?? '')}
      ${archived}
    </td>
    ${showOwner ? html`<td>${list.owner_name}</td>` : ''}
    <td>${list.total}</td>
    <td class="status-counts">${countsText(counts.get(list.id))}</td>
    <td>${restoreButton(list, actor)}</td>
  </tr>`;
}

function newListForm(db: DatabaseSync, actor: Actor): SafeHtml {
  const owner = isManager(actor)
    ? [selectField('Owner', 'ownerId', userOptions(db), actor.id)]
    : [];
  const body = postForm('/prospecting', 'Create list', [
    textField('Name', 'name', '', { required: true, max: 120 }),
    textAreaField('Description', 'description', '', 1000),
    ...owner,
  ]);
  return addDetails({ id: 'new-list', summary: 'New list', formAction: '/prospecting', body });
}

export function prospectingPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const archived = url.searchParams.get('archived') === '1';
  const lists = listsFor(db, actor, archived);
  const counts = statusCounts(db);
  const showOwner = actor.role !== 'banker';
  const headers = ['List', ...(showOwner ? ['Owner'] : []), 'Entries', 'By status', ''];
  const rows = lists.map((list) => listRow(list, counts, showOwner, actor));
  const filter = html`<form class="filters" method="get">
    <label
      ><input type="checkbox" name="archived" value="1" ${archived ? 'checked' : ''} /> Archived
      lists only</label
    >
    <div class="filter-actions"><button type="submit">Filter</button></div>
  </form>`;
  const empty = 'No prospect lists yet. Make one, then add contacts and companies to it.';
  return layout(
    'Prospecting lists',
    html`${pageHeader('Prospecting lists', 'People and companies you are working to reach')}
    ${canWrite(actor) ? newListForm(db, actor) : ''}
    ${listCard(table(headers, rows, empty, [showOwner ? 3 : 2]), filter)}`,
  );
}

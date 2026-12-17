import { stuckPill } from './deal-stage-lines.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { shortDate } from '../../insights/format.ts';
import { formatWholeDollars } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { CHANGE_KINDS, changesSinceLastWeek } from './my-pipeline-changes.ts';
import type { WeekChanges } from './my-pipeline-changes.ts';
import {
  daysInStageOf,
  groupByStage,
  myPipelineDeals,
  stuckReasonsOf,
  totalsOf,
} from './my-pipeline-data.ts';
import type { PipelineDeal, StageGroup, Totals } from './my-pipeline-data.ts';
import { card, pageHeader, statTiles, tileMoney } from './layout-widgets.ts';
import { TERMS, glossary, termLabel } from './terms.ts';
import { productTag } from './deal-product.ts';
import { foldCard } from './phone-fold.ts';
import { subline } from './record-layout.ts';
import { seenUserOptions } from './user-pickers.ts';
import { selectField, table } from './widgets.ts';
import { recencyTag } from './when.ts';

/** Whose deals the page shows: one banker's, or the whole team the viewer sees (`ownerId` null). */
export type PipelineScope = { ownerId: string | null; title: string; canPick: boolean };

const WEEK_LABEL = 'Changed since last week';

function totalsLine(totals: Totals): string {
  const deals = `${totals.count} deal${totals.count === 1 ? '' : 's'}`;
  return `${deals}, ${formatWholeDollars(totals.amount)}, weighted ${formatWholeDollars(totals.weighted)}`;
}

/** "2 outstanding items": document requests still waiting on the member. */
function outstandingNote(deal: PipelineDeal): SafeHtml | '' {
  const count = deal.outstanding_items;
  if (count === 0) {
    return '';
  }
  return html`<a class="sub" href="${dealPath(deal.id)}#sec-requests"
    >${count} outstanding item${count === 1 ? '' : 's'}</a
  >`;
}

function dealRow(deal: PipelineDeal, today: string, showOwner: boolean): SafeHtml {
  const reasons = stuckReasonsOf(deal, today);
  const flag = reasons.length
    ? html`${stuckPill(reasons)}<small class="pipe-why">${reasons.join('; ')}</small>`
    : '';
  const touched = deal.last_activity ? recencyTag(deal.last_activity) : 'None yet';
  const owner = showOwner ? html`<td class="r-sub">${deal.owner_name ?? 'Unassigned'}</td>` : '';
  return html`<tr>
    <td class="r-title">
      <a href="${dealPath(deal.id)}">${deal.name}</a>
      ${subline(productTag(deal.product, deal.product_family))} ${outstandingNote(deal)}
    </td>
    <td><a href="${companyPath(deal.company_id)}">${deal.company_name}</a></td>
    ${owner}
    <td class="r-end">
      ${deal.amount_cents === null ? 'No amount' : formatWholeDollars(deal.amount_cents)}
    </td>
    <td class="r-sub r-strong">
      ${deal.expected_close_on ? shortDate(deal.expected_close_on) : ''}
    </td>
    <td class="r-sub">${deal.next_step ?? ''}</td>
    <td>${touched}</td>
    <td>${daysInStageOf(deal, today)}</td>
    <td class="r-act">${flag}</td>
  </tr>`;
}

/** The stage's footer row: count and amount under their columns, then the weighted amount. */
function totalsRow(totals: Totals, showOwner: boolean): SafeHtml {
  const deals = `${totals.count} deal${totals.count === 1 ? '' : 's'}`;
  return html`<tr class="total">
    <td colspan="${showOwner ? 3 : 2}"><strong>Total (${deals})</strong></td>
    <td class="r-end"><strong>${formatWholeDollars(totals.amount)}</strong></td>
    <td colspan="5">
      ${termLabel('weighted', 'Weighted')} <strong>${formatWholeDollars(totals.weighted)}</strong>
    </td>
  </tr>`;
}

function stageCard(group: StageGroup, today: string, showOwner: boolean): SafeHtml {
  const headers = ['Deal', 'Company', 'Amount', 'Expected close', 'Next step', 'Last touch'];
  const owner = showOwner ? ['Owner'] : [];
  const columns = [...headers.slice(0, 2), ...owner, ...headers.slice(2), 'Days in stage', 'Flag'];
  const rows = group.deals.map((deal) => dealRow(deal, today, showOwner));
  const numeric = showOwner ? [4, 8] : [3, 7];
  const footed = rows.length ? [...rows, totalsRow(group.totals, showOwner)] : rows;
  return card(
    group.title,
    table(columns, footed, 'No open deals.', numeric, [], { className: 'phone-rows' }),
  );
}

function changesCard(found: WeekChanges): SafeHtml {
  if (!found.week) {
    return card(
      WEEK_LABEL,
      html`<p class="muted">No weekly snapshot has been saved yet to compare with.</p>`,
    );
  }
  const blocks = CHANGE_KINDS.map((kind) => ({
    kind,
    items: found.changes.filter((item) => item.kind === kind),
  }))
    .filter((block) => block.items.length > 0)
    .map(
      ({ kind, items }) =>
        html`<h3>${kind} (${items.length})</h3>
          <ul class="pipe-changes">
            ${items.map(
              (item) =>
                html`<li><a href="${dealPath(item.dealId)}">${item.name}</a>: ${item.detail}</li>`,
            )}
          </ul>`,
    );
  const body = blocks.length
    ? html`${blocks}`
    : html`<p class="muted">Nothing has changed in these deals.</p>`;
  // On the phone the week's changes fold under one line, so the stages come first.
  return foldCard(
    `${WEEK_LABEL} (${found.changes.length})`,
    html`<p class="muted">
        Compared with the saved forecast of the week of ${shortDate(found.week)}.
      </p>
      ${body}`,
  );
}

/**
 * Relationship deals and referrals out sit apart: they carry no amount and never count in the deal
 * tiles.
 */
function asideCard(title: string, aside: PipelineDeal[], showOwner: boolean): SafeHtml | '' {
  if (aside.length === 0) {
    return '';
  }
  const rows = aside.map(
    (deal) =>
      html`<tr>
        <td><a href="${dealPath(deal.id)}">${deal.name}</a></td>
        <td><a href="${companyPath(deal.company_id)}">${deal.company_name}</a></td>
        ${showOwner ? html`<td>${deal.owner_name ?? 'Unassigned'}</td>` : ''}
        <td>${deal.pipeline_name}: ${deal.stage_name}</td>
        <td>${deal.last_activity ? recencyTag(deal.last_activity) : 'None yet'}</td>
      </tr>`,
  );
  const owner = showOwner ? ['Owner'] : [];
  const headers = [title, 'Company', ...owner, 'Stage', 'Last touch'];
  return card(
    `${title === 'Relationship' ? 'Relationships' : 'Referrals out'} (${aside.length})`,
    table(headers, rows, ''),
  );
}

function picker(db: DatabaseSync, actor: Actor, ownerId: string | null): SafeHtml {
  const options = [['team', 'Team'] as const, ...seenUserOptions(db, sightOf(db, actor))];
  return html`<form class="filters pipe-pick" method="get" action="/pipeline">
    ${selectField('Show', 'owner', options, ownerId ?? 'team')}
    <div class="filter-actions"><button type="submit">Show</button></div>
  </form>`;
}

function tiles(totals: Totals, outstanding: number): SafeHtml {
  return statTiles([
    { label: 'Open deals', value: totals.count },
    { label: 'Amount', ...tileMoney(totals.amount) },
    { label: 'Weighted', ...tileMoney(totals.weighted), hint: TERMS.weighted },
    {
      label: 'Outstanding items',
      value: outstanding,
      hint: 'Documents requested on these deals that have not arrived yet.',
    },
  ]);
}

/** My pipeline: open deals by stage with totals, what changed since last week, and a printable layout. */
export function myPipelinePage(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  scope: PipelineScope,
): SafeHtml {
  const sight = sightOf(db, actor);
  const all = myPipelineDeals(db, sight, scope.ownerId);
  const deals = all.filter((deal) => deal.pipeline_kind === 'product');
  const relationships = all.filter((deal) => deal.pipeline_kind === 'relationship');
  const referrals = all.filter((deal) => deal.pipeline_kind === 'referral');
  const outstanding = deals.reduce((sum, deal) => sum + deal.outstanding_items, 0);
  const total = totalsOf(deals);
  const showOwner = scope.ownerId === null;
  const stages = groupByStage(deals).map((group) => stageCard(group, today, showOwner));
  const empty = deals.length ? '' : card('Open deals', html`<p class="muted">No open deals.</p>`);
  const subtitle = `Open deals by stage, as of ${shortDate(today)}.`;
  return layout(
    scope.title,
    html`<div class="mypipe">
      ${pageHeader(scope.title, subtitle)} ${scope.canPick ? picker(db, actor, scope.ownerId) : ''}
      ${tiles(total, outstanding)}
      ${changesCard(changesSinceLastWeek(db, sight, scope.ownerId, today))} ${stages}${empty}
      ${asideCard('Relationship', relationships, showOwner)}
      ${asideCard('Referral', referrals, showOwner)}
      ${card('Grand total', html`<p class="pipe-sub">${totalsLine(total)}</p>`)}
      ${glossary(['weighted'])}
    </div>`,
  );
}

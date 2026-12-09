import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { LOST_REASONS, PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { formatCents } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, referralSourcePath } from '../paths.ts';
import { activeStages, dealHistory, loadDealDetail } from './deal-data.ts';
import type { DealDetail, HistoryRow } from './deal-data.ts';
import { editForm, ownerForm, stageActions } from './deal-forms.ts';
import { statusPill } from './deals.ts';
import { card } from './layout-widgets.ts';
import { dealPanels } from './panels.ts';
import { longDate, money, recordColumns, recordHeader, summaryList } from './record-layout.ts';
import type { SummaryItem } from './record-layout.ts';

/** "Stage 3 of 6" among the pipeline's open stages; closed deals show their stage name only. */
function stagePosition(db: DatabaseSync, deal: DealDetail): string {
  if (deal.status !== 'open') {
    return deal.stage_name;
  }
  const open = activeStages(db, deal.pipeline_id).filter((stage) => stage.kind === 'open');
  const index = open.findIndex((stage) => stage.id === deal.stage_id);
  return `${deal.stage_name} (stage ${index + 1} of ${open.length})`;
}

function weightedCents(deal: DealDetail): number | null {
  return deal.amount_cents === null
    ? null
    : Math.round((deal.amount_cents * deal.probability_bps) / 10_000);
}

function summaryItems(db: DatabaseSync, deal: DealDetail): SummaryItem[] {
  const items: SummaryItem[] = [
    { label: 'Pipeline', value: deal.pipeline_name },
    { label: 'Stage', value: stagePosition(db, deal), strong: true },
    { label: 'Product', value: labelOf(PRODUCTS, deal.product) },
    { label: 'Amount', value: money(deal.amount_cents), strong: true },
    { label: 'Requested', value: money(deal.requested_amount_cents) },
    { label: 'Probability', value: `${deal.probability_bps / 100}%` },
    { label: 'Weighted amount', value: money(weightedCents(deal)) },
    { label: 'Expected close', value: longDate(deal.expected_close_on) },
  ];
  if (deal.status === 'won') {
    items.push({ label: 'Closed amount', value: money(deal.closed_amount_cents) });
  }
  if (deal.status !== 'open') {
    items.push({ label: 'Closed on', value: longDate(deal.closed_on) });
  }
  if (deal.status === 'lost') {
    const reason = labelOf(LOST_REASONS, deal.lost_reason);
    items.push({
      label: 'Lost reason',
      value: deal.lost_detail ? `${reason}: ${deal.lost_detail}` : reason,
    });
  }
  return items;
}

function relatedLinks(deal: DealDetail): SafeHtml {
  const company = html`<a href="${companyPath(deal.company_id)}">${deal.company_name}</a>`;
  const contact = deal.primary_contact_id
    ? html`<a href="${contactPath(deal.primary_contact_id)}">${deal.primary_contact_name}</a>`
    : 'None';
  const source = deal.referral_source_id
    ? html`<a href="${referralSourcePath(deal.referral_source_id)}">${deal.referral_source_name}</a>
        ${deal.referred_on ? `on ${longDate(deal.referred_on)}` : ''}`
    : 'None';
  const room = deal.concept_room_url?.startsWith('https://')
    ? html`<a href="${deal.concept_room_url}">Banker room</a>`
    : '';
  const memo = deal.concept_memo_url?.startsWith('https://')
    ? html`<a href="${deal.concept_memo_url}">Draft memo</a>`
    : '';
  return html`<dl class="summary">
    <div>
      <dt>Company</dt>
      <dd>${company}</dd>
    </div>
    <div>
      <dt>Primary contact</dt>
      <dd>${contact}</dd>
    </div>
    <div>
      <dt>Referral source</dt>
      <dd>${source}</dd>
    </div>
    ${
      room || memo
        ? html`<div>
            <dt>Concept</dt>
            <dd>${room} ${memo}</dd>
          </div>`
        : ''
    }
  </dl>`;
}

function describeStage(event: HistoryRow, to: string): string {
  if (event.status === 'won') {
    const amount = event.amount_cents === null ? '' : ` for ${formatCents(event.amount_cents)}`;
    return `Won in ${to}${amount}`;
  }
  return event.status === 'lost'
    ? `Marked lost (${to})`
    : `Moved from ${event.from_stage ?? 'a stage'} to ${to}`;
}

/** One history row in words. */
export function describeEvent(event: HistoryRow): string {
  const to = event.to_stage ?? 'a stage';
  const amount = event.amount_cents === null ? 'none' : formatCents(event.amount_cents);
  const words: Record<string, string> = {
    created: `Created in ${to}`,
    owner: event.owner_name ? `Owner set to ${event.owner_name}` : 'Owner cleared: Unassigned',
    amount: `Amount changed to ${amount}`,
    reopened: `Reopened at ${to}`,
  };
  return event.kind === 'stage' ? describeStage(event, to) : (words[event.kind] ?? event.kind);
}

function historyCard(db: DatabaseSync, dealId: string): SafeHtml {
  const items = dealHistory(db, dealId).map((event) => {
    const by = event.human ? event.actor_name : `${event.actor_name} (automatic)`;
    return html`<li>
      ${describeEvent(event)} <span class="sub">${event.at.slice(0, 10)} by ${by}</span>
    </li>`;
  });
  return card(
    'History',
    html`<ul class="deal-history">
      ${items}
    </ul>`,
  );
}

export function dealPage(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const deal = loadDealDetail(db, id);
  if (!deal) {
    throw new AppError(404, 'Deal not found');
  }
  const canWrite = actor.role !== 'analyst';
  const panels = dealPanels.map((panel) => panel(db, actor, id));
  const main = html`${card('Summary', html`${relatedLinks(deal)} ${summaryList(summaryItems(db, deal))}`)}
  ${canWrite ? card('Stage', stageActions(db, actor, deal)) : ''} ${historyCard(db, id)} ${panels}`;
  const ownerBody = html`<p>${deal.owner_name ?? 'Unassigned'}</p>
    ${canWrite ? ownerForm(db, actor, deal) : ''}`;
  const side = html`${canWrite ? card('Details', editForm(db, deal)) : ''}
  ${card('Owner', ownerBody)}`;
  return layout(
    deal.name,
    html`${recordHeader({
      collection: { label: 'Deals', href: '/deals' },
      title: deal.name,
      subtitle: deal.company_name,
      badge: statusPill(deal.status),
      symbol: 'briefcase',
    })}
    ${recordColumns(main, side)}`,
  );
}

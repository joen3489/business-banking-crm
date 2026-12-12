import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { LOST_REASONS, PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, referralSourcePath } from '../paths.ts';
import { activeStages, loadDealDetail } from './deal-data.ts';
import type { DealDetail } from './deal-data.ts';
import { nextStepItems, termItems } from './deal-terms.ts';
import { editForm, ownerForm, stageActions } from './deal-forms.ts';
import { statusPill } from './deals.ts';
import { card } from './layout-widgets.ts';
import { customDetailsCard } from './custom-details.ts';
import { dealPanels } from './panels.ts';
import type { PanelExtras } from './panels.ts';
import { relationshipBanner } from './prospect-flag.ts';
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

/** The next step and its date; an open deal's date in the past reads as overdue. */
function nextStepRows(deal: DealDetail): SummaryItem[] {
  const overdue =
    deal.status === 'open' && deal.next_step_on !== null && deal.next_step_on < configuredToday();
  return nextStepItems(deal).map((item) =>
    overdue && item.label === 'Next step on' ? { ...item, value: `${item.value} (overdue)` } : item,
  );
}

function summaryItems(db: DatabaseSync, deal: DealDetail): SummaryItem[] {
  const items: SummaryItem[] = [
    ...nextStepRows(deal),
    { label: 'Team', value: deal.unit_name },
    { label: 'Pipeline', value: deal.pipeline_name },
    { label: 'Stage', value: stagePosition(db, deal), strong: true },
    { label: 'Product', value: labelOf(PRODUCTS, deal.product) },
    { label: 'Amount', value: money(deal.amount_cents), strong: true },
    { label: 'Requested', value: money(deal.requested_amount_cents) },
    { label: 'Probability', value: `${deal.probability_bps / 100}%` },
    { label: 'Weighted amount', value: money(weightedCents(deal)) },
    { label: 'Expected close', value: longDate(deal.expected_close_on) },
  ];
  items.push(...termItems(deal));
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

export function dealPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  extras: PanelExtras = {},
): SafeHtml {
  const deal = loadDealDetail(db, sightOf(db, actor), id);
  if (!deal) {
    throw new AppError(404, 'Deal not found');
  }
  const canWrite = actor.role !== 'analyst';
  const panels = dealPanels.map((panel) => panel(db, actor, id, extras));
  const main = html`${card('Summary', html`${relatedLinks(deal)} ${summaryList(summaryItems(db, deal))}`)}
  ${canWrite ? stageActions(db, actor, deal) : ''} ${panels}`;
  const ownerBody = html`<p>${deal.owner_name ?? 'Unassigned'}</p>
    ${canWrite ? ownerForm(db, actor, deal) : ''}`;
  const side = html`${canWrite ? card('Details', editForm(db, deal)) : ''}
  ${customDetailsCard(db, actor, 'deal', id)} ${card('Owner', ownerBody)}`;
  return layout(
    deal.name,
    html`${recordHeader({
      collection: { label: 'Deals', href: '/deals' },
      title: deal.name,
      subtitle: deal.company_name,
      badge: statusPill(deal.status),
      symbol: 'briefcase',
      actions: html`${extras.email ?? ''}<a
          class="button"
          href="${companyPath(deal.company_id, '/prep')}"
          >Meeting prep</a
        >`,
    })}
    ${relationshipBanner(db, actor, deal.company_id)} ${recordColumns(main, side)}`,
  );
}

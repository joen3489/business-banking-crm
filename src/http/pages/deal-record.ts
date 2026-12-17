import { starButton } from '../favorites.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { COMPETITORS, LOST_REASONS, labelOf } from '../../domain/vocab.ts';
import { productWithFamily } from './deal-product.ts';
import { AppError } from '../../errors.ts';
import { currentPagePath } from '../form-state.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, referralSourcePath } from '../paths.ts';
import { activeStages, loadDealDetail } from './deal-data.ts';
import type { DealDetail } from './deal-data.ts';
import { termItems } from './deal-terms.ts';
import { hiddenDealFields } from '../../domain/hidden-fields.ts';
import { dealBar, editForm, ownerForm } from './deal-forms.ts';
import { statusPill } from './deals.ts';
import { card, pill } from './layout-widgets.ts';
import { customDetailsCard, missingRequiredLabels } from './custom-details.ts';
import { dealPanels } from './panels.ts';
import { stageLines } from './deal-stage-lines.ts';
import { GLOSSARY } from './terms.ts';
import type { Term } from './terms.ts';
import { siblingDealsLine } from './deal-panels.ts';
import { dealCounts } from './record-counts.ts';
import { drawSlots, layoutSections } from './record-sections.ts';
import { dateTag } from './when.ts';
import type { PanelExtras } from './panels.ts';
import { relationshipBanner } from './prospect-flag.ts';
import { relationshipLine } from './relationship-links.ts';
import {
  longDate,
  money,
  recordColumns,
  recordHeader,
  recordTitle,
  summaryList,
} from './record-layout.ts';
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

/** A relationship deal's amount is its optional estimate; its product deals carry the money. */
function amountItem(deal: DealDetail): SummaryItem {
  return deal.pipeline_kind === 'relationship'
    ? { label: 'Estimated relationship size', value: money(deal.relationship_size_cents) }
    : { label: 'Amount', value: money(deal.amount_cents), strong: true, hint: hintOf('amount') };
}

const hintOf = (term: Term): string => GLOSSARY[term].text;

/** The stage's chance to close, said in the tip on "Stage": "Underwriting: 60% chance to close." */
function stageHint(deal: DealDetail): string {
  const chance = `${deal.stage_name}: ${deal.probability_bps / 100}% chance to close.`;
  return `${chance} ${hintOf('stageChance')}`;
}

/** The six things a banker scans a deal for; on an open deal Next step takes a full row. */
function headlineItems(db: DatabaseSync, deal: DealDetail): SummaryItem[] {
  const overdue =
    deal.status === 'open' && deal.next_step_on !== null && deal.next_step_on < configuredToday();
  const step = deal.next_step ?? '';
  const stepOn = deal.next_step_on
    ? html` · ${dateTag(deal.next_step_on)}${overdue ? ' (overdue)' : ''}`
    : '';
  const contact = deal.primary_contact_id
    ? html`<a href="${contactPath(deal.primary_contact_id)}">${deal.primary_contact_name}</a>`
    : 'None';
  return [
    amountItem(deal),
    { label: 'Stage', value: stagePosition(db, deal), strong: true, hint: stageHint(deal) },
    {
      label: 'Expected close',
      value: dateTag(deal.expected_close_on),
      hint: hintOf('expectedClose'),
    },
    { label: 'Primary contact', value: contact },
    { label: 'Owner', value: deal.owner_name ?? 'Unassigned', hint: hintOf('dealOwner') },
    { label: 'Next step', value: html`${step}${stepOn}`, wide: deal.status === 'open' },
  ];
}

function closedItems(deal: DealDetail): SummaryItem[] {
  if (deal.status === 'open') {
    return [];
  }
  const items: SummaryItem[] = [];
  if (deal.status === 'won') {
    items.push({
      label: 'Closed amount',
      value: money(deal.closed_amount_cents),
      hint: hintOf('closedAmount'),
    });
  }
  items.push({ label: 'Closed on', value: dateTag(deal.closed_on) });
  if (deal.status === 'lost') {
    const reason = labelOf(LOST_REASONS, deal.lost_reason);
    items.push({
      label: 'Lost reason',
      value: deal.lost_detail ? `${reason}: ${deal.lost_detail}` : reason,
      hint: hintOf('lostReason'),
    });
    if (deal.lost_competitor) {
      items.push({ label: 'Lost to', value: labelOf(COMPETITORS, deal.lost_competitor) });
    }
  }
  return items;
}

/** Everything the six headline fields leave out, behind "All details". */
function otherItems(db: DatabaseSync, deal: DealDetail): SummaryItem[] {
  return [
    { label: 'Team', value: deal.unit_name },
    { label: 'Pipeline', value: deal.pipeline_name },
    { label: 'Product', value: productWithFamily(db, deal.product) },
    { label: 'Requested', value: money(deal.requested_amount_cents) },
    { label: 'Probability', value: `${deal.probability_bps / 100}%`, hint: hintOf('stageChance') },
    { label: 'Weighted amount', value: money(weightedCents(deal)), hint: hintOf('weighted') },
    ...termItems(deal),
  ];
}

/** "Needed: Annual review date, Guarantor" for required custom fields still empty; nothing when none. */
function neededLine(db: DatabaseSync, dealId: string): SafeHtml | '' {
  const missing = missingRequiredLabels(db, 'deal', dealId);
  return missing.length
    ? html`<p class="needed">${pill('Needed', 'warn')} ${missing.join(', ')}</p>`
    : '';
}

/** Summary labels each hideable built-in field shows under. */
const HIDDEN_LABELS: Record<string, readonly string[]> = {
  expected_close: ['Expected close'],
  next_step: ['Next step'],
  primary_contact: ['Primary contact'],
  requested_amount: ['Requested'],
  loan_terms: [
    'Rate',
    'Term',
    'Amortization',
    'Purpose',
    'Collateral',
    'Collateral type',
    'Property address',
  ],
};

/** Leaves out the summary items of the fields the deal's pipeline hides. */
function withoutHidden(items: SummaryItem[], hidden: ReadonlySet<string>): SummaryItem[] {
  const labels = new Set([...hidden].flatMap((key) => HIDDEN_LABELS[key] ?? []));
  return items.filter((item) => !labels.has(item.label));
}

function summaryCard(db: DatabaseSync, sight: Sight, deal: DealDetail): SafeHtml {
  const hidden = hiddenDealFields(db, deal.pipeline_id);
  const all = html`<details class="all-details">
    <summary>All details</summary>
    ${relatedLinks(deal, hidden.has('referral_source'))}
    ${summaryList(withoutHidden(otherItems(db, deal), hidden))}
  </details>`;
  const top = summaryList(
    withoutHidden([...headlineItems(db, deal), ...closedItems(deal)], hidden),
  );
  const stage = stageLines(db, sight, deal, configuredToday());
  return card('Summary', html`${top}${stage}${neededLine(db, deal.id)}${all}`);
}

/** After "Next stage ›" the page says where the deal went; only the deal's real stage is ever named. */
function movedNotice(deal: DealDetail): SafeHtml | '' {
  const query = new URL(currentPagePath() ?? '/', 'http://local').searchParams;
  return query.get('movedTo') === deal.stage_id
    ? html`<p class="notice" role="status">Moved to ${deal.stage_name}.</p>`
    : '';
}

function relatedLinks(deal: DealDetail, hideReferral: boolean): SafeHtml {
  const company = html`<a href="${companyPath(deal.company_id)}">${deal.company_name}</a>`;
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
    ${
      hideReferral
        ? ''
        : html`<div>
            <dt>Referral source</dt>
            <dd>${source}</dd>
          </div>`
    }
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
  const sight = sightOf(db, actor);
  const deal = loadDealDetail(db, sight, id);
  if (!deal) {
    throw new AppError(404, 'Deal not found');
  }
  const canWrite = actor.role !== 'analyst';
  const { nav, body } = layoutSections(
    drawSlots(db, actor, id, extras, dealPanels),
    dealCounts(db, actor, id),
  );
  // A banker sees the owner in Summary, with a tip saying a manager reassigns; the card is for those who can change it.
  const ownerChange = canWrite ? ownerForm(db, actor, deal) : '';
  const side = html`${canWrite ? card('Details', editForm(db, deal)) : ''}
  ${customDetailsCard(db, actor, 'deal', id)}
  ${
    ownerChange
      ? card(
          'Owner',
          html`<p>${deal.owner_name ?? 'Unassigned'}</p>
            ${ownerChange}`,
        )
      : ''
  }`;
  const company = html`<a href="${companyPath(deal.company_id)}">${deal.company_name}</a>`;
  return layout(
    recordTitle('Deal', deal.name),
    html`${movedNotice(deal)}${recordHeader({
      collection: { label: 'Deals', href: '/deals' },
      parent: {
        collection: { label: 'Companies', href: '/companies' },
        record: { label: deal.company_name, href: companyPath(deal.company_id) },
      },
      title: deal.name,
      subtitle: html`${company} ·
      ${deal.pipeline_kind === 'relationship' ? 'Relationship' : productWithFamily(db, deal.product)}
      · Owner: ${deal.owner_name ?? 'Unassigned'}${siblingDealsLine(db, actor, deal)}`,
      badge: html`${statusPill(deal.status)}${starButton(db, actor, 'deal', deal.id)}`,
      symbol: 'briefcase',
    })}
    ${relationshipBanner(db, actor, deal.company_id)} ${dealBar(db, actor, deal, extras.email)}
    ${relationshipLine(db, sight, deal)} ${nav}
    ${recordColumns(html`${summaryCard(db, sight, deal)}${body}`, side)}`,
  );
}

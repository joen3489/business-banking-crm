import { productTag } from './deal-product.ts';
import type { SafeHtml } from '../html.ts';
import { html } from '../html.ts';
import { formatWholeDollars, formatTileDollars } from '../../money.ts';
import { dealPath } from '../paths.ts';
import type { StageInfo } from './deal-data.ts';
import type { BoardDeal } from './board-data.ts';
import { forecastOptions } from './deal-forms.ts';
import { pill } from './layout-widgets.ts';
import { classifyDeal, stuckTip } from './today-deals.ts';
import { longDate } from './record-layout.ts';
import { postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';

export type BoardContext = {
  today: string;
  writable: boolean;
  stages: StageInfo[];
  returnPath: string;
};

function initials(name: string | null): string {
  if (!name) {
    return 'Unassigned';
  }
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join('');
}

function hiddenField(name: string, value: string): SafeHtml {
  return html`<input type="hidden" name="${name}" value="${value}" />`;
}

/** One click to a neighbouring stage; the board shows "Moved ... Undo" afterwards. */
function stepForm(deal: BoardDeal, target: StageInfo | undefined, label: string, back: string) {
  if (!target) {
    return html``;
  }
  const fields = [
    hiddenField('stageId', target.id),
    hiddenField('fromStageId', deal.stage_id),
    hiddenField('returnTo', back),
  ];
  return postForm(dealPath(deal.id, '/move'), label, fields, deal.version, {
    variant: 'secondary',
    small: true,
  });
}

/** Any other open stage, folded under More. */
function otherStageForm(deal: BoardDeal, context: BoardContext): SafeHtml {
  const options: Option[] = context.stages.map((stage) => [stage.id, stage.name] as const);
  const fields = [
    selectField('Other stage', 'stageId', options, deal.stage_id),
    hiddenField('fromStageId', deal.stage_id),
    hiddenField('returnTo', context.returnPath),
  ];
  return postForm(dealPath(deal.id, '/move'), 'Move', fields, deal.version, {
    variant: 'secondary',
    small: true,
  });
}

function forecastForm(deal: BoardDeal, returnPath: string): SafeHtml {
  const fields = [
    selectField('Forecast', 'forecastCategory', forecastOptions(), deal.forecast_category),
    hiddenField('returnTo', returnPath),
  ];
  return postForm(dealPath(deal.id, '/forecast'), 'Set', fields, deal.version, {
    variant: 'secondary',
    small: true,
  });
}

/** Win and Lose open a confirmation page; the board is where it returns to. */
function closeLinks(deal: BoardDeal, returnPath: string): SafeHtml {
  const query = new URLSearchParams({ returnTo: returnPath }).toString();
  return html`<div class="board-close-links">
    <a href="${dealPath(deal.id, `/win?${query}`)}">Win</a>
    <a href="${dealPath(deal.id, `/lose?${query}`)}">Lose</a>
  </div>`;
}

/** Back and Next stage: one row of 32px buttons. */
function stepButtons(deal: BoardDeal, context: BoardContext): SafeHtml {
  const index = context.stages.findIndex((stage) => stage.id === deal.stage_id);
  const back = stepForm(deal, context.stages[index - 1], '‹ Back', context.returnPath);
  const next = stepForm(deal, context.stages[index + 1], 'Next stage ›', context.returnPath);
  return html`<div class="board-controls">${back} ${next}</div>`;
}

/** The rarer controls, folded under More at the card's top right. */
function moreControls(deal: BoardDeal, context: BoardContext): SafeHtml {
  return html`<details class="board-more">
    <summary>More</summary>
    <div class="board-more-body">
      ${otherStageForm(deal, context)} ${forecastForm(deal, context.returnPath)}
      ${closeLinks(deal, context.returnPath)}
    </div>
  </details>`;
}

function nextStepLine(deal: BoardDeal, today: string): SafeHtml {
  if (!deal.next_step && !deal.next_step_on) {
    return html``;
  }
  const overdue = deal.next_step_on !== null && deal.next_step_on < today;
  const text = `Next: ${deal.next_step ?? 'follow up'}`;
  const when = deal.next_step_on ? `${text}, ${longDate(deal.next_step_on)}` : text;
  const label = overdue ? `${when} (overdue)` : when;
  return html`<div class="board-next-step ${overdue ? 'overdue' : ''}" title="${label}">
    ${text}
  </div>`;
}

function stuckFlag(deal: BoardDeal, today: string): SafeHtml | '' {
  const { group, reasons } = classifyDeal(deal, today);
  if (group !== 'stuck') {
    return '';
  }
  return html`<span class="pill warn" title="${stuckTip(reasons)}">Stuck</span>`;
}

/** A product card names its product; a relationship card counts the company's product deals. */
function productLine(deal: BoardDeal): SafeHtml {
  if (deal.product !== '') {
    return productTag(deal.product, deal.product_family);
  }
  const products = `${deal.basket_count} product${deal.basket_count === 1 ? '' : 's'}`;
  return html`<span>${products} · ${formatTileDollars(deal.basket_cents)} open</span>`;
}

/** The compact card: name, amount, owner, close date, stuck flag, next step and the controls. */
export function boardCard(deal: BoardDeal, context: BoardContext): SafeHtml {
  const pastClose = deal.expected_close_on !== null && deal.expected_close_on < context.today;
  const amount = deal.amount_cents === null ? 'No amount' : formatWholeDollars(deal.amount_cents);
  const shown = deal.product === '' ? 'Relationship' : amount;
  const close = deal.expected_close_on
    ? `Close ${longDate(deal.expected_close_on)}`
    : 'No close date';
  return html`<article class="board-card">
    <div class="board-card-head">
      <a class="board-card-name" href="${dealPath(deal.id)}" title="${deal.company_name}"
        >${deal.name}</a
      >
      ${context.writable ? moreControls(deal, context) : ''}
    </div>
    <div class="board-card-line board-card-product">${productLine(deal)}</div>
    <div class="board-card-line">
      <strong>${shown}</strong>
      <span title="${deal.owner_name ?? 'Unassigned'}">${initials(deal.owner_name)}</span>
    </div>
    <div class="board-card-line">
      <span>${close}</span> ${pastClose ? pill('Past due', 'warn') : ''}
      ${stuckFlag(deal, context.today)}
    </div>
    ${nextStepLine(deal, context.today)} ${context.writable ? stepButtons(deal, context) : ''}
  </article>`;
}

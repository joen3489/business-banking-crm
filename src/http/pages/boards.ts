import { rememberField } from '../list-defaults.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredDateOf, configuredToday } from '../../dates.ts';
import { PRODUCTS } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { formatCents } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { activeStages } from './deal-data.ts';
import type { StageInfo } from './deal-data.ts';
import { activePipelines, boardFilters, closedSummary, openBoardDeals } from './board-data.ts';
import type { BoardDeal, BoardFilters, BoardPipeline } from './board-data.ts';
import { forecastOptions } from './deal-forms.ts';
import { glossary } from './terms.ts';
import { foldFilters, pageHeader, pill } from './layout-widgets.ts';
import { daysUntil, longDate } from './record-layout.ts';
import { filterActions, postForm, selectField, userOptions, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';
import { addDays } from '../../domain/key-dates.ts';

const STALE_DAYS = 30;
const RECENT_DAYS = 30;

function dealCount(count: number): string {
  return `${count} ${count === 1 ? 'deal' : 'deals'}`;
}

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

function weighted(deal: BoardDeal): number {
  return Math.round(((deal.amount_cents ?? 0) * deal.probability_bps) / 10_000);
}

function dateDaysBefore(today: string, days: number): string {
  return addDays(today, -days);
}

/** The board's own URL with its filters, so a move lands back on the same view. */
function boardUrl(pipeline: BoardPipeline, params: URLSearchParams): string {
  const query = params.toString();
  const base = `/boards/${encodeURIComponent(pipeline.key)}`;
  return query ? `${base}?${query}` : base;
}

function moveForm(deal: BoardDeal, stages: StageInfo[], returnPath: string): SafeHtml {
  const options: Option[] = stages
    .filter((stage) => stage.kind === 'open')
    .map((stage) => [stage.id, stage.name] as const);
  const returnTo = html`<input type="hidden" name="returnTo" value="${returnPath}" />`;
  return postForm(
    dealPath(deal.id, '/move'),
    'Move',
    [selectField('Stage', 'stageId', options, deal.stage_id), returnTo],
    deal.version,
    { variant: 'secondary', small: true },
  );
}

/** Win and Lose open a confirmation page; the board is where it returns to. */
function closeLinks(deal: BoardDeal, returnPath: string): SafeHtml {
  const query = new URLSearchParams({ returnTo: returnPath }).toString();
  return html`<div class="board-card-line">
    <a href="${dealPath(deal.id, `/win?${query}`)}">Win</a>
    <a href="${dealPath(deal.id, `/lose?${query}`)}">Lose</a>
  </div>`;
}

function forecastForm(deal: BoardDeal, returnPath: string): SafeHtml {
  const returnTo = html`<input type="hidden" name="returnTo" value="${returnPath}" />`;
  return postForm(
    dealPath(deal.id, '/forecast'),
    'Set',
    [
      selectField('Forecast', 'forecastCategory', forecastOptions(), deal.forecast_category),
      returnTo,
    ],
    deal.version,
    { variant: 'secondary', small: true },
  );
}

function stageAge(days: number): SafeHtml {
  if (days <= 0) {
    return html`<span>New in stage</span>`;
  }
  const text = `${days} ${days === 1 ? 'day' : 'days'} in stage`;
  return days > STALE_DAYS ? pill(text, 'warn') : html`<span>${text}</span>`;
}

type BoardContext = { today: string; writable: boolean; stages: StageInfo[]; returnPath: string };

function nextStepLine(deal: BoardDeal, today: string): SafeHtml {
  if (!deal.next_step && !deal.next_step_on) {
    return html``;
  }
  const overdue = deal.next_step_on !== null && deal.next_step_on < today;
  const when = deal.next_step_on ? html`<span>${longDate(deal.next_step_on)}</span>` : '';
  return html`<div class="board-card-line">
    <span>Next: ${deal.next_step ?? 'follow up'}</span> ${when}
    ${overdue ? pill('Overdue', 'warn') : ''}
  </div>`;
}

function card(deal: BoardDeal, context: BoardContext): SafeHtml {
  const days = daysUntil(configuredDateOf(deal.stage_entered_at), context.today);
  const pastClose = deal.expected_close_on !== null && deal.expected_close_on < context.today;
  const amount = deal.amount_cents === null ? 'No amount' : formatCents(deal.amount_cents);
  return html`<article class="board-card">
    <a class="board-card-name" href="${dealPath(deal.id)}">${deal.name}</a>
    <div class="sub"><a href="${companyPath(deal.company_id)}">${deal.company_name}</a></div>
    <div class="board-card-line">
      <strong>${amount}</strong> <span>${initials(deal.owner_name)}</span>
    </div>
    <div class="board-card-line">${stageAge(days)}</div>
    <div class="board-card-line">
      ${deal.expected_close_on ? html`<span>Close ${longDate(deal.expected_close_on)}</span>` : ''}
      ${pastClose ? pill('Past due', 'warn') : ''}
    </div>
    ${nextStepLine(deal, context.today)}
    ${context.writable ? moveForm(deal, context.stages, context.returnPath) : ''}
    ${context.writable ? closeLinks(deal, context.returnPath) : ''}
    ${context.writable ? forecastForm(deal, context.returnPath) : ''}
  </article>`;
}

function column(stage: StageInfo, deals: BoardDeal[], context: BoardContext): SafeHtml {
  const total = deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0);
  const weightedTotal = deals.reduce((sum, deal) => sum + weighted(deal), 0);
  const cards = deals.map((deal) => card(deal, context));
  return html`<section class="board-column">
    <h2>${stage.name}</h2>
    <p class="board-totals">
      ${dealCount(deals.length)} · ${formatCents(total)}
      <span class="sub">Weighted ${formatCents(weightedTotal)}</span>
    </p>
    ${cards}
  </section>`;
}

function closedColumn(
  pipeline: BoardPipeline,
  status: 'won' | 'lost',
  summary: { count: number; cents: number },
  owner: string,
): SafeHtml {
  const href = `/deals?status=${status}&pipelineId=${encodeURIComponent(pipeline.id)}&owner=${encodeURIComponent(owner)}`;
  return html`<section class="board-column board-closed">
    <h2>${status === 'won' ? 'Won' : 'Lost'}, last ${RECENT_DAYS} days</h2>
    <p class="board-totals">${dealCount(summary.count)} · ${formatCents(summary.cents)}</p>
    <a href="${href}">See these deals</a>
  </section>`;
}

const CLOSE_OPTIONS: Option[] = [
  ['month', 'This month'],
  ['quarter', 'This quarter'],
];

function filterForm(db: DatabaseSync, filters: BoardFilters): SafeHtml {
  const owners: Option[] = [['mine', 'Mine'], ['unassigned', 'Unassigned'], ...userOptions(db)];
  return html`<form class="filters" method="get">
    ${rememberField} ${selectField('Owner', 'owner', owners, filters.owner, 'Anyone')}
    ${selectField('Product', 'product', vocabOptions(PRODUCTS), filters.product, 'All products')}
    ${selectField('Expected close', 'close', CLOSE_OPTIONS, filters.close, 'Any time')}
    ${filterActions()}
  </form>`;
}

function tabs(pipelines: BoardPipeline[], current: BoardPipeline): SafeHtml {
  const links = pipelines.map(
    (pipeline) =>
      html`<a
        href="/boards/${encodeURIComponent(pipeline.key)}"
        ${pipeline.id === current.id ? html`aria-current="page"` : ''}
        >${pipeline.name}</a
      >`,
  );
  return html`<nav class="record-tabs" aria-label="Pipelines">${links}</nav>`;
}

/** The key of the first pipeline that is not archived, or undefined when there is none. */
export function firstBoardKey(db: DatabaseSync): string | undefined {
  return activePipelines(db)[0]?.key;
}

export function boardPage(
  db: DatabaseSync,
  actor: Actor,
  pipelineKey: string,
  params: URLSearchParams,
): SafeHtml {
  const pipelines = activePipelines(db);
  const pipeline = pipelines.find((item) => item.key === pipelineKey);
  if (!pipeline) {
    throw new AppError(404, 'Pipeline not found');
  }
  const sight = sightOf(db, actor);
  const filters = boardFilters(params);
  const today = configuredToday();
  const stages = activeStages(db, pipeline.id);
  const deals = openBoardDeals(db, pipeline.id, filters, actor.id, today, sight);
  const returnPath = boardUrl(pipeline, params);
  const context = { today, writable: actor.role !== 'analyst', stages, returnPath };
  const columns = stages
    .filter((stage) => stage.kind === 'open')
    .map((stage) =>
      column(
        stage,
        deals.filter((deal) => deal.stage_id === stage.id),
        context,
      ),
    );
  const since = dateDaysBefore(today, RECENT_DAYS);
  const won = closedSummary(db, pipeline.id, 'won', since, filters, actor.id, sight);
  const lost = closedSummary(db, pipeline.id, 'lost', since, filters, actor.id, sight);
  return layout(
    `${pipeline.name} board`,
    html`${pageHeader('Boards')} ${tabs(pipelines, pipeline)}
      ${foldFilters(filterForm(db, filters))}
      <div class="board-scroll">
        <div class="board">
          ${columns} ${closedColumn(pipeline, 'won', won, filters.owner)}
          ${closedColumn(pipeline, 'lost', lost, filters.owner)}
        </div>
      </div>
      ${glossary(['weighted', 'commit', 'bestCase', 'pipeline', 'omitted'])}`,
  );
}

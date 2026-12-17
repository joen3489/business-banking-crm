import { rememberField } from '../list-defaults.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { pipelineProducts } from '../../domain/products.ts';
import { PRODUCT_FAMILIES } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { formatWholeDollars } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { activeStages } from './deal-data.ts';
import type { StageInfo } from './deal-data.ts';
import { activePipelines, boardFilters, closedSummary, openBoardDeals } from './board-data.ts';
import type { BoardDeal, BoardFilters, BoardPipeline } from './board-data.ts';
import { glossary, termLabel } from './terms.ts';
import { tip } from './tip.ts';
import { boardCard } from './board-card.ts';
import type { BoardContext } from './board-card.ts';
import { moveNotice } from './board-notice.ts';
import { foldFilters, pageHeader } from './layout-widgets.ts';
import { filterActions, selectField, userOptions, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';
import { addDays } from '../../domain/key-dates.ts';

const RECENT_DAYS = 30;

function dealCount(count: number): string {
  return `${count} ${count === 1 ? 'deal' : 'deals'}`;
}

function weighted(deal: BoardDeal): number {
  return Math.round(((deal.amount_cents ?? 0) * deal.probability_bps) / 10_000);
}

function dateDaysBefore(today: string, days: number): string {
  return addDays(today, -days);
}

/** The moves a board remembers for one page view; no link or form carries them forward. */
const TRANSIENT_PARAMS = ['moved', 'from', 'mv', 'undone'];

function boardParams(params: URLSearchParams): URLSearchParams {
  const kept = new URLSearchParams(params);
  TRANSIENT_PARAMS.forEach((name) => kept.delete(name));
  return kept;
}

/** The board's own URL with its filters, so a move lands back on the same view. */
function boardUrl(pipeline: BoardPipeline, params: URLSearchParams): string {
  const query = params.toString();
  const base = `/boards/${encodeURIComponent(pipeline.key)}`;
  return query ? `${base}?${query}` : base;
}

function dealTotals(deals: BoardDeal[]): SafeHtml {
  const total = deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0);
  const weightedTotal = deals.reduce((sum, deal) => sum + weighted(deal), 0);
  return html`${dealCount(deals.length)} · ${formatWholeDollars(total)}
    <span class="sub"
      >${termLabel('weighted', 'Weighted')} ${formatWholeDollars(weightedTotal)}</span
    >`;
}

/** A relationship column adds up the open product deals (the viewer sees) of its companies. */
function relationshipTotals(deals: BoardDeal[]): SafeHtml {
  const open = deals.reduce((sum, deal) => sum + deal.basket_cents, 0);
  const noun = deals.length === 1 ? 'relationship' : 'relationships';
  return html`${deals.length} ${noun} · ${formatWholeDollars(open)}
    <span class="sub">Open product deals</span>`;
}

/** An open product stage's name carries its chance to close in a tip. */
function stageTitle(stage: StageInfo, relationship: boolean): SafeHtml | string {
  if (relationship || stage.kind !== 'open') {
    return stage.name;
  }
  const chance = `Chance to close for the ${stage.name} stage: ${stage.chance_bps / 100}%. Set under Settings, Pipelines.`;
  return tip(stage.name, chance);
}

function column(
  stage: StageInfo,
  deals: BoardDeal[],
  context: BoardContext,
  relationship: boolean,
): SafeHtml {
  const cards = deals.map((deal) => boardCard(deal, context));
  return html`<section class="board-column">
    <header class="board-column-head">
      <h2>${stageTitle(stage, relationship)}</h2>
      <p class="board-totals">${relationship ? relationshipTotals(deals) : dealTotals(deals)}</p>
    </header>
    ${cards}
  </section>`;
}

function closedLine(
  pipeline: BoardPipeline,
  status: 'won' | 'lost',
  summary: { count: number; cents: number },
  owner: string,
): SafeHtml {
  const href = `/deals?status=${status}&pipelineId=${encodeURIComponent(pipeline.id)}&owner=${encodeURIComponent(owner)}`;
  return html`<span class="board-closed">
    <strong>${status === 'won' ? 'Won' : 'Lost'}, last ${RECENT_DAYS} days:</strong>
    ${dealCount(summary.count)} · ${formatWholeDollars(summary.cents)}
    <a href="${href}">See these deals</a>
  </span>`;
}

const CLOSE_OPTIONS: Option[] = [
  ['month', 'This month'],
  ['quarter', 'This quarter'],
];

function filterForm(
  db: DatabaseSync,
  pipelineId: string,
  filters: BoardFilters,
  compact: boolean,
): SafeHtml {
  const owners: Option[] = [['mine', 'Mine'], ['unassigned', 'Unassigned'], ...userOptions(db)];
  const keep = compact ? html`<input type="hidden" name="compact" value="1" />` : '';
  return html`<form class="filters" method="get">
    ${keep} ${rememberField} ${selectField('Owner', 'owner', owners, filters.owner, 'Anyone')}
    ${selectField('Product', 'product', [...pipelineProducts(db, pipelineId)], filters.product, 'All products')}
    ${selectField('Product family', 'family', vocabOptions(PRODUCT_FAMILIES), filters.family, 'All families')}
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

/** A link that turns the compact view (no next steps) on or off, keeping the filters. */
function compactToggle(pipeline: BoardPipeline, params: URLSearchParams, compact: boolean) {
  const target = new URLSearchParams(params);
  if (compact) {
    target.delete('compact');
  } else {
    target.set('compact', '1');
  }
  return html`<a
    class="board-compact-toggle"
    href="${boardUrl(pipeline, target)}"
    aria-pressed="${compact ? 'true' : 'false'}"
    >${compact ? 'Compact: on' : 'Compact'}</a
  >`;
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
  const stages = activeStages(db, pipeline.id).filter((stage) => stage.kind === 'open');
  const deals = openBoardDeals(db, pipeline.id, filters, actor.id, today, sight);
  const clean = boardParams(params);
  const compact = clean.get('compact') === '1';
  const returnPath = boardUrl(pipeline, clean);
  const context = { today, writable: actor.role !== 'analyst', stages, returnPath };
  const columns = stages.map((stage) =>
    column(
      stage,
      deals.filter((deal) => deal.stage_id === stage.id),
      context,
      pipeline.kind === 'relationship',
    ),
  );
  const since = dateDaysBefore(today, RECENT_DAYS);
  const won = closedSummary(db, pipeline.id, 'won', since, filters, actor.id, sight);
  const lost = closedSummary(db, pipeline.id, 'lost', since, filters, actor.id, sight);
  const notice = moveNotice(db, actor, params, returnPath);
  return layout(
    `${pipeline.name} board`,
    html`${pageHeader('Boards')} ${notice} ${tabs(pipelines, pipeline)}
      ${foldFilters(filterForm(db, pipeline.id, filters, compact))}
      <div class="board-summary">
        ${compactToggle(pipeline, clean, compact)}
        ${closedLine(pipeline, 'won', won, filters.owner)}
        ${closedLine(pipeline, 'lost', lost, filters.owner)}
      </div>
      <div class="${compact ? 'board-scroll board-compact' : 'board-scroll'}">
        <div class="board">${columns}</div>
      </div>
      ${glossary(['weighted', 'commit', 'bestCase', 'pipeline', 'omitted'])}`,
  );
}

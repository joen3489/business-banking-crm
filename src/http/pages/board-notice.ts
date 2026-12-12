import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { dealPath } from '../paths.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { movedDeal, stageName } from './board-data.ts';
import { postForm } from './widgets.ts';

/** The board address without the one-view move marks, plus the mark that says an undo happened. */
function afterUndoPath(returnPath: string, dealId: string): string {
  const url = new URL(returnPath, 'http://local');
  url.searchParams.set('undone', dealId);
  return `${url.pathname}${url.search}`;
}

function undoForm(dealId: string, fromStageId: string, version: number, returnPath: string) {
  const fields = [
    html`<input type="hidden" name="stageId" value="${fromStageId}" />`,
    html`<input type="hidden" name="returnTo" value="${afterUndoPath(returnPath, dealId)}" />`,
  ];
  return postForm(dealPath(dealId, '/move'), 'Undo', fields, version, { small: true });
}

function mayUndo(
  db: DatabaseSync,
  actor: Actor,
  status: string,
  fromStageId: string,
  version: number,
): boolean {
  const writer = actor.role !== 'analyst' && status === 'open';
  return writer && Number.isInteger(version) && stageName(db, fromStageId) !== '';
}

/**
 * The line a stage move leaves on the board for one page view. "Moved Foxglove to Discovery" offers
 * Undo, which moves the deal back with the version the move produced, so a deal someone has changed
 * since is refused rather than overwritten. After an undo the line says where the deal is back.
 */
export function moveNotice(
  db: DatabaseSync,
  actor: Actor,
  params: URLSearchParams,
  returnPath: string,
): SafeHtml | '' {
  const sight = sightOf(db, actor);
  const undone = params.get('undone');
  const movedId = params.get('moved');
  const deal = movedDeal(db, sight, undone ?? movedId ?? '');
  if (!deal) {
    return '';
  }
  if (undone) {
    return html`<div class="notice" role="status">
      Moved ${deal.name} back to ${deal.stage_name}
    </div>`;
  }
  const from = params.get('from') ?? '';
  const version = Number(params.get('mv'));
  const canUndo = mayUndo(db, actor, deal.status, from, version);
  const undo = canUndo ? undoForm(deal.id, from, version, returnPath) : '';
  return html`<div class="notice board-notice" role="status">
    <span>Moved ${deal.name} to ${deal.stage_name}${undo ? ' ·' : ''}</span> ${undo}
  </div>`;
}

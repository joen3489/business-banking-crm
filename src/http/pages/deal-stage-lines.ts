import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { lastTouchSql } from '../../domain/last-contact.ts';
import { missingToReach } from '../../domain/stage-rules.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { activeStages } from './deal-data.ts';
import type { DealDetail } from './deal-data.ts';
import { pill } from './layout-widgets.ts';
import { STAGE_RULE_COLUMNS, classifyDeal } from './today-deals.ts';
import { GLOSSARY } from './terms.ts';
import { tip } from './tip.ts';
import type { AttentionDeal } from './today-deals.ts';

/** The deal as Today reads it, so the deal page flags it Stuck exactly when Today does. */
function attentionDealOf(db: DatabaseSync, sight: Sight, id: string): AttentionDeal | undefined {
  return db
    .prepare(
      `SELECT d.id, d.name, d.company_id, '' AS company_name, d.expected_close_on, d.next_step,
              d.stage_entered_at, d.created_at, ${STAGE_RULE_COLUMNS},
              ${lastTouchSql('d.id', sight)} AS last_activity
       FROM deals d WHERE d.id = ? AND d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(id) as AttentionDeal | undefined;
}

/** The Stuck pill with a tip: this deal's reasons, then the rule. */
export function stuckPill(reasons: readonly string[]): SafeHtml {
  const these = reasons.length ? `This deal: ${reasons.join('; ')}. ` : '';
  return tip(pill('Stuck', 'warn'), `${these}${GLOSSARY.stuck.text}`, 'Stuck');
}

function stuckLine(db: DatabaseSync, sight: Sight, deal: DealDetail, today: string) {
  const row = attentionDealOf(db, sight, deal.id);
  const { group, reasons } = row ? classifyDeal(row, today) : { group: null, reasons: [] };
  return group === 'stuck'
    ? html`<p class="needed">${stuckPill(reasons)} ${reasons.join('; ')}</p>`
    : '';
}

/** "Needed for Underwriting: Expected close, Appraised value" before the next stage is tried. */
function neededForNext(db: DatabaseSync, deal: DealDetail): SafeHtml | '' {
  const open = activeStages(db, deal.pipeline_id).filter((stage) => stage.kind === 'open');
  const next = open[open.findIndex((stage) => stage.id === deal.stage_id) + 1];
  const missing = next ? missingToReach(db, deal, next.id) : [];
  return missing.length && next
    ? html`<p class="needed">${pill(`Needed for ${next.name}`, 'warn')} ${missing.join(', ')}</p>`
    : '';
}

/** Under the stage: the Stuck flag with its reasons, the stage's guidance, and what the next stage needs. */
export function stageLines(
  db: DatabaseSync,
  sight: Sight,
  deal: DealDetail,
  today: string,
): SafeHtml | '' {
  if (deal.status !== 'open') {
    return '';
  }
  const stage = db
    .prepare('SELECT guidance FROM pipeline_stages WHERE id = ?')
    .get(deal.stage_id) as { guidance: string | null } | undefined;
  const guidance = stage?.guidance
    ? html`<p class="stage-guidance"><strong>${deal.stage_name}:</strong> ${stage.guidance}</p>`
    : '';
  return html`${stuckLine(db, sight, deal, today)}${guidance}${neededForNext(db, deal)}`;
}

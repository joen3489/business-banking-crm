import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { exposureOf } from './exposure-data.ts';
import type { Exposure, ExposureLine } from './exposure-data.ts';
import { card } from './layout-widgets.ts';
import { money, subline, summaryList } from './record-layout.ts';

/** Said when a related loan or deal sits behind a team wall; never with an amount or a name. */
export const HIDDEN_EXPOSURE = 'Some related exposure is not visible to you.';

const KIND_WORDS: Record<ExposureLine['kind'], string> = {
  loan: 'Booked loan',
  pipeline: 'Open lending deal',
  guaranty: 'Guaranty',
};

function lineItem(line: ExposureLine, companyId: string): SafeHtml {
  const company =
    line.companyId === companyId
      ? line.relation
      : html`<a href="${companyPath(line.companyId)}">${line.companyName}</a>, ${line.relation}`;
  return html`<li>
    <a href="${line.href}">${line.label}</a> <strong>${money(line.cents)}</strong>
    ${subline(html`${KIND_WORDS[line.kind]}: ${company}`)} ${line.note ? subline(line.note) : ''}
  </li>`;
}

function linesFold(exposure: Exposure, companyId: string): SafeHtml | '' {
  const count = exposure.lines.length;
  if (count === 0) {
    return '';
  }
  return html`<details class="exposure-lines">
    <summary>${count === 1 ? 'Show the 1 line' : `Show the ${count} lines`}</summary>
    <ul>
      ${exposure.lines.map((line) => lineItem(line, companyId))}
    </ul>
  </details>`;
}

/** The figures, then each line behind a fold, then the wall notice when some exposure is hidden. */
export function exposureBody(exposure: Exposure, companyId: string): SafeHtml {
  const notice = exposure.hidden ? html`<p class="muted">${HIDDEN_EXPOSURE}</p>` : '';
  if (exposure.lines.length === 0) {
    return html`<p class="muted">No loans, lending pipeline or guaranties on file.</p>
      ${notice}`;
  }
  return html`${summaryList([
    { label: 'Booked loans', value: money(exposure.bookedCents) },
    { label: 'Open lending pipeline', value: money(exposure.pipelineCents) },
    { label: 'Guaranties', value: money(exposure.guarantyCents) },
    { label: 'Total exposure', value: money(exposure.totalCents), strong: true },
  ])}
  ${linesFold(exposure, companyId)}${notice}`;
}

/**
 * The side-column card on a company page: what the credit union lends this company, its related
 * companies and the companies sharing a guarantor with it, at our share, as far as the viewer sees.
 */
export function exposureCard(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const exposure = exposureOf(db, sightOf(db, actor), companyId);
  return card('Total exposure', exposureBody(exposure, companyId));
}

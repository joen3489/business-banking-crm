import { configuredDateOf } from '../../dates.ts';
import type { Holding } from '../../domain/holdings.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { pill } from './layout-widgets.ts';
import { longDate } from './record-layout.ts';
import { tip } from './tip.ts';

/** "Total deposits: $1,250,000 (Deposit balances, as of Dec 9, 2026)". */
function sourceLine(holding: Holding): string {
  const when = holding.as_of ? `, as of ${longDate(configuredDateOf(holding.as_of))}` : '';
  return `${holding.label}: ${holding.value} (${holding.source}${when})`;
}

/** "Has", with every value behind it in a tip, or "Does not have". */
export function holdsCell(familyLabel: string, held: Holding[]): SafeHtml {
  if (held.length === 0) {
    return html`<span class="muted">Does not have</span>`;
  }
  return tip(pill('Has', 'good'), held.map(sourceLine).join('; '), `${familyLabel} holding`);
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { formatCents } from '../../money.ts';
import { loanDifferences } from '../../tableau/loan-diff.ts';
import type { LoanDifference } from '../../tableau/loan-diff.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { pill } from './layout-widgets.ts';
import { longDate } from './record-layout.ts';

/** "Differs from Tableau" with the figures Tableau holds and the date its report last listed the loan. */
export function differsMarker(difference: LoanDifference): SafeHtml {
  const on = longDate(difference.seenOn);
  const parts = [
    difference.balance ? `balance ${formatCents(difference.balance.tableauCents)}` : '',
    difference.maturity ? `matures ${longDate(difference.maturity.tableauOn)}` : '',
  ].filter(Boolean);
  return html`<div class="tableau-differs">
    ${pill('Differs from Tableau', 'warn')}
    <span class="muted">${difference.feed} shows ${parts.join(' and ')}, as of ${on}.</span>
  </div>`;
}

/** The differences among the given loans (by id) the viewer may see, keyed by loan id. */
export function differencesOfLoans(
  db: DatabaseSync,
  actor: Actor,
  loanIds: readonly string[],
): Map<string, LoanDifference> {
  const found = loanDifferences(db, sightOf(db, actor), { by: 'id', values: loanIds });
  return new Map(found.map((difference) => [difference.loanId, difference]));
}

/** The marker for one loan, or nothing when the loan agrees with Tableau or is not in a Tableau loan feed. */
export function tableauMarker(db: DatabaseSync, actor: Actor, loanId: string): SafeHtml | '' {
  const difference = differencesOfLoans(db, actor, [loanId]).get(loanId);
  return difference ? differsMarker(difference) : '';
}

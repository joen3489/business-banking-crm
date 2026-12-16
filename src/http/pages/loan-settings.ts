import type { DatabaseSync } from 'node:sqlite';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';

registerSavedNotice('loan-settings', () => html`<p class="notice" role="status">Saved.</p>`);

const WINDOWS = [60, 90, 120, 150, 180, 270, 365];

/** Settings, Loan settings: managers and admins choose how far ahead Today warns about renewals. */
export function loanSettingsPage(db: DatabaseSync): SafeHtml {
  const row = db
    .prepare("SELECT renewal_lookahead_days AS days, version FROM loan_settings WHERE id = 'main'")
    .get() as { days: number; version: number };
  const options: Option[] = WINDOWS.map((days) => [String(days), `${days} days`] as const);
  const form = postForm(
    '/admin/loans',
    'Save loan settings',
    [selectField('Warn about renewals', 'renewalLookaheadDays', options, String(row.days))],
    row.version,
  );
  return layout(
    'Loan settings',
    html`${pageHeader('Loan settings')}
    ${card(
      'Renewals',
      html`<p>
          Today lists loans maturing within this many days (and any past their maturity) that have
          no renewal deal started.
        </p>
        ${form}`,
    )}`,
  );
}

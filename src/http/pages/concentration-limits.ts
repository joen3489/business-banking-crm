import type { DatabaseSync } from 'node:sqlite';
import { DIMENSIONS } from '../../reports/concentration.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { money } from './record-layout.ts';
import { moneyField, postForm, table } from './widgets.ts';

registerSavedNotice('concentration-limit', () => html`<p class="notice" role="status">Saved.</p>`);

type LimitRow = {
  dimension: string;
  group_key: string;
  limit_cents: number | null;
  version: number;
};

/** Where one row's limit is posted: the dimension and the row's key are in the address. */
export function limitPath(dimension: string, key: string): string {
  return `/admin/concentration/${encodeURIComponent(dimension)}/${encodeURIComponent(key)}`;
}

function limitRows(db: DatabaseSync): Map<string, LimitRow> {
  const rows = db
    .prepare('SELECT dimension, group_key, limit_cents, version FROM concentration_limits')
    .all() as LimitRow[];
  return new Map(rows.map((row) => [`${row.dimension}:${row.group_key}`, row]));
}

function limitRow(dimension: string, key: string, label: string, stored?: LimitRow): SafeHtml {
  const cents = stored?.limit_cents ?? null;
  const form = postForm(
    limitPath(dimension, key),
    'Save',
    [moneyField(`Limit for ${label} ($)`, 'limitDollars', cents)],
    stored?.version,
    { small: true },
  );
  return html`<tr>
    <td>${label}</td>
    <td>${cents === null ? 'No limit' : money(cents)}</td>
    <td>${form}</td>
  </tr>`;
}

/**
 * Settings, Concentration limits (managers and admins): a limit per product family, NAICS sector and
 * collateral type. The concentration report flags a row over its limit, over it with the pipeline,
 * or with its booked balance at 80% of it or more.
 */
export function concentrationLimitsPage(db: DatabaseSync): SafeHtml {
  const stored = limitRows(db);
  const cards = DIMENSIONS.map((dimension) => {
    const rows = dimension
      .choices()
      .map(([key, label]) =>
        limitRow(dimension.key, key, label, stored.get(`${dimension.key}:${key}`)),
      );
    return card(
      dimension.title,
      table([dimension.heading, 'Current limit', 'Set limit'], rows, 'Nothing to limit.', [2]),
    );
  });
  return layout(
    'Concentration limits',
    html`${pageHeader(
        'Concentration limits',
        'Board limits for the concentration report. Leave the amount empty and save to remove a limit.',
      )}
      <p><a href="/reports/concentration">Open the concentration report</a></p>
      ${cards}`,
  );
}

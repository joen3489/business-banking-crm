import type { DatabaseSync } from 'node:sqlite';
import { activeChoices } from '../../domain/choices.ts';
import { tierCadences } from '../../domain/touch.ts';
import type { TierCadence } from '../../domain/touch.ts';
import { RELATIONSHIP_TIERS } from '../../domain/vocab.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { postForm, table, textField } from './widgets.ts';

registerSavedNotice('tiers', () => html`<p class="notice" role="status">Saved.</p>`);

export const TIERS_PATH = '/admin/relationship-tiers';

function tierRow(tier: readonly [string, string], cadence: TierCadence | undefined): SafeHtml {
  const days = cadence?.cadence_days;
  const form = postForm(
    TIERS_PATH,
    'Save',
    [
      html`<input type="hidden" name="tier" value="${tier[0]}" />`,
      textField(`Days between contacts for tier ${tier[1]}`, 'cadenceDays', days ?? '', {
        type: 'number',
        max: 4,
        required: true,
      }),
    ],
    cadence?.version,
  );
  return html`<tr>
    <td>Tier ${tier[1]}</td>
    <td>${days === undefined ? 'Not set: never due' : `Every ${days} days`}</td>
    <td>${form}</td>
  </tr>`;
}

/**
 * Settings, Relationship tiers: how often a company of each tier should hear from its banker. The
 * tiers themselves are a choice list (Settings, Choice lists, Relationship tiers).
 */
export function relationshipTiersPage(db: DatabaseSync): SafeHtml {
  const cadences = new Map(tierCadences(db).map((row) => [row.tier, row]));
  const rows = activeChoices(RELATIONSHIP_TIERS).map((tier) =>
    tierRow(tier, cadences.get(tier[0])),
  );
  return layout(
    'Relationship tiers',
    html`${pageHeader('Relationship tiers')}
    ${card(
      'Contact cadence',
      html`<p>
          A company with a tier is due for a touch once its last call, meeting or email is older
          than this. Notes do not count. Bankers see their companies due on Today and in the digest;
          managers see their line grouped by banker. Rename or add tiers in
          <a href="/admin/choices#relationship_tier">Choice lists</a>.
        </p>
        <div class="scroll-x">${table(['Tier', 'Cadence', 'Change'], rows, 'No tiers yet.')}</div>`,
    )}`,
  );
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { configuredDateOf, configuredToday } from '../../dates.ts';
import { activeChoices } from '../../domain/choices.ts';
import type { Holding } from '../../domain/holdings.ts';
import { PRODUCT_FAMILIES, RELATIONSHIP_TIERS, TEAM_ROLES, labelOf } from '../../domain/vocab.ts';
import { formatWholeDollars } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { exposureBody } from './exposure-panel.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { loadPrep } from './prep-data.ts';
import type { Prep } from './prep-data.ts';
import { activitySection, dealsSection } from './prep-sections.ts';
import { longDate, recordTitle, summaryList } from './record-layout.ts';
import { loansOf, loansSection, relatedSection, rolesSection } from './relationship-sections.ts';
import { basketOf } from './share-of-basket.ts';
import { dayTag, whenTag } from './when.ts';

/** The summary lists the last ten activities; the prep sheet lists five. */
const SUMMARY_ACTIVITIES = 10;

const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The relationship at a glance: who serves it, its tier, membership, contact and review dates. */
function overviewCard(prep: Prep): SafeHtml {
  const { company } = prep;
  const team = prep.team.map(
    (member) => `${member.display_name} (${labelOf(TEAM_ROLES, member.role)})`,
  );
  const tier = textOf(company.tier);
  const nextReview = textOf(company.next_review_on);
  return card(
    'Relationship',
    summaryList([
      { label: 'Relationship manager', value: company.owner_name ?? 'Unassigned', strong: true },
      { label: 'Relationship team', value: team.join(', ') || 'Nobody else named' },
      { label: 'Tier', value: tier ? labelOf(RELATIONSHIP_TIERS, tier) : 'No tier' },
      {
        label: 'Member since',
        value: company.member_since ? longDate(company.member_since) : 'Not a member',
      },
      { label: 'Last contact', value: prep.contact.last ? dayTag(prep.contact.last) : 'Never' },
      { label: 'Next relationship review', value: nextReview ? longDate(nextReview) : 'Not set' },
    ]),
  );
}

/** "Total deposits: $1,250,000 (Deposit balances, as of Dec 9, 2026)". */
function holdingText(holding: Holding): string {
  const when = holding.as_of ? `, as of ${longDate(configuredDateOf(holding.as_of))}` : '';
  return `${holding.label}: ${holding.value} (${holding.source}${when})`;
}

/**
 * "Holdings and share of basket": each family the company holds with the figures behind it, the
 * families with an open deal, the gaps, and the basket's totals. Printed, so no tips: the source
 * and as-of date of every value is written out.
 */
function holdingsCard(db: DatabaseSync, sight: Sight, companyId: string, today: string): SafeHtml {
  const basket = basketOf(db, sight, companyId, today);
  const label = (family: string) => labelOf(PRODUCT_FAMILIES, family);
  const held = [...basket.held.entries()].map(
    ([family, values]) =>
      html`<li><strong>${label(family)}</strong>: ${values.map(holdingText).join('; ')}</li>`,
  );
  const open = activeChoices(PRODUCT_FAMILIES)
    .filter(([key]) => basket.deals.some((deal) => deal.family === key))
    .map(([, name]) => name);
  const gaps = basket.undiscussed.map(([, name]) => name);
  const totals = `Open ${formatWholeDollars(basket.openCents)}, weighted ${formatWholeDollars(basket.weightedCents)}, won this year ${formatWholeDollars(basket.wonThisYearCents)}`;
  return card(
    'Holdings and share of basket',
    html`${
      held.length
        ? html`<ul>
            ${held}
          </ul>`
        : html`<p class="muted">No holdings on file.</p>`
    }
    ${summaryList([
      { label: 'Open product deals', value: open.join(', ') || 'None' },
      { label: 'Not yet discussed', value: gaps.join(', ') || 'None' },
      { label: 'Share of basket', value: totals },
    ])}`,
  );
}

function printBar(companyId: string): SafeHtml {
  return html`<div class="print-bar" role="note">
    <span>Print layout. Print it with your browser: Ctrl+P, or Command+P on a Mac.</span>
    <a href="${companyPath(companyId)}">Back to the company</a>
  </div>`;
}

/**
 * The relationship summary (`/companies/:id/prep?view=summary`): the whole relationship on at most
 * two letter pages for a loan committee packet or a manager's review. It leaves out the prep
 * sheet's talking points and industry, and adds the household, holdings, loans with ticklers and
 * the last ten activities. Everything is read through the viewer's sight.
 */
export function relationshipSummaryPage(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
  printedAt: string,
): SafeHtml {
  const sight = sightOf(db, actor);
  const today = configuredToday();
  const prep = loadPrep(db, sight, companyId, null, today, SUMMARY_ACTIVITIES);
  const { company } = prep;
  const subtitle = [company.dba_name, company.city, company.state].filter(Boolean).join(', ');
  return layout(
    recordTitle('Relationship summary', company.legal_name),
    html`<div class="prep print-view relationship-summary">
      ${printBar(company.id)}
      ${pageHeader(`Relationship summary: ${company.legal_name}`, subtitle || undefined)}
      <div class="summary-columns">
        ${overviewCard(prep)} ${card('Total exposure', exposureBody(prep.exposure, company.id))}
      </div>
      ${relatedSection(db, sight, company.id)} ${holdingsCard(db, sight, company.id, today)}
      ${loansSection(loansOf(db, sight, company.id), today)} ${dealsSection(prep)}
      ${rolesSection(db, company.id)} ${activitySection(prep)}
      <p class="print-footer">Printed by ${actor.name}, on ${whenTag(printedAt)}.</p>
    </div>`,
  );
}

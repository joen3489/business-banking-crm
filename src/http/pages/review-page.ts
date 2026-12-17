import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { nextReviewAfter } from '../../domain/relationship-review.ts';
import { RELATIONSHIP_TIERS, TEAM_ROLES, labelOf } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { whenFromToday } from './company-key-dates.ts';
import { exposureBody } from './exposure-panel.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { loadPrep } from './prep-data.ts';
import type { Prep } from './prep-data.ts';
import { activitySection, dealsSection } from './prep-sections.ts';
import { breadcrumb, longDate, recordTitle, summaryList } from './record-layout.ts';
import { loansOf, loansSection, relatedSection, rolesSection } from './relationship-sections.ts';
import { lastReviewOf } from './review-card.ts';
import { companyTableauPanel } from './tableau-panel.ts';
import { dateField, postForm, textAreaField, textField } from './widgets.ts';
import { dayTag } from './when.ts';

export const REVIEW_PATH = '/review';
export const FOLLOW_UP_ROWS = 3;

function dueLine(nextOn: string | null, today: string): string {
  return nextOn ? `${longDate(nextOn)} (${whenFromToday(nextOn, today).toLowerCase()})` : 'Not set';
}

/** Who serves the company, its tier, contact and review dates: the first things to confirm. */
function relationshipCard(db: DatabaseSync, actor: Actor, prep: Prep): SafeHtml {
  const { company } = prep;
  const nextOn = typeof company.next_review_on === 'string' ? company.next_review_on : null;
  const last = lastReviewOf(db, sightOf(db, actor), company.id);
  const team = prep.team.map(
    (member) => `${member.display_name} (${labelOf(TEAM_ROLES, member.role)})`,
  );
  const tier = typeof company.tier === 'string' ? labelOf(RELATIONSHIP_TIERS, company.tier) : '';
  return card(
    'Relationship',
    summaryList([
      { label: 'Review due', value: dueLine(nextOn, prep.today), strong: true },
      { label: 'Last review', value: last ? dayTag(last.occurred_at) : 'None logged' },
      { label: 'Relationship manager', value: company.owner_name ?? 'Unassigned' },
      { label: 'Relationship team', value: team.join(', ') || 'Nobody else named' },
      { label: 'Tier', value: tier || 'No tier' },
      { label: 'Last contact', value: prep.contact.last ? dayTag(prep.contact.last) : 'Never' },
      {
        label: 'Member since',
        value: company.member_since ? longDate(company.member_since) : 'Not a member',
      },
    ]),
  );
}

function followUpRows(): SafeHtml[] {
  return Array.from({ length: FOLLOW_UP_ROWS }, (_unused, index) => {
    const number = index + 1;
    return html`<div class="review-task">
      ${textField(`Follow-up task ${number}`, `taskTitle${number}`, '', { max: 200 })}
      ${dateField('Due', `taskDue${number}`, '')}
    </div>`;
  });
}

/** One Save: the review note, the next review date and up to three follow-up tasks. */
function saveCard(prep: Prep): SafeHtml {
  const nextOn =
    typeof prep.company.next_review_on === 'string' ? prep.company.next_review_on : null;
  const fields = [
    textAreaField('Review notes', 'notes', '', 20000, 6),
    dateField('Next review', 'nextReviewOn', nextReviewAfter(nextOn, prep.today), true),
    html`<p class="muted">
      Twelve months after this review was due. Change it if the cycle moves.
    </p>`,
    ...followUpRows(),
  ];
  return card(
    'Save the review',
    postForm(companyPath(prep.company.id, REVIEW_PATH), 'Save review', fields, undefined, {
      variant: 'primary',
    }),
  );
}

function headerActions(companyId: string): SafeHtml {
  return html`<a class="button small" href="${companyPath(companyId, '/prep?view=summary')}"
      >Relationship summary</a
    >
    <a class="button small" href="${companyPath(companyId)}">Company page</a>`;
}

/**
 * "Relationship review": the prep sheet's facts arranged as a checklist (people and roles, related
 * companies, loans with maturities and ticklers, deposits from Tableau, open deals, last contact)
 * with one Save at the foot. Everything is read through the viewer's sight. It prints on one or two
 * pages without the form.
 */
export function reviewPage(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const sight = sightOf(db, actor);
  const today = configuredToday();
  const prep = loadPrep(db, sight, companyId, null, today);
  const { company } = prep;
  const crumb = breadcrumb('Companies', '/companies', 'Relationship review', {
    label: company.legal_name,
    href: companyPath(company.id),
  });
  const intro = 'Confirm each section with the client and the file, then save once.';
  return layout(
    recordTitle('Relationship review', company.legal_name),
    html`${crumb} ${pageHeader(`Review: ${company.legal_name}`, intro, headerActions(company.id))}
      <div class="prep review">
        ${relationshipCard(db, actor, prep)} ${rolesSection(db, company.id)}
        ${relatedSection(db, sight, company.id)}
        ${card('Total exposure', exposureBody(prep.exposure, company.id))}
        ${loansSection(loansOf(db, sight, company.id), today)}
        ${companyTableauPanel(db, actor, company.id)} ${dealsSection(prep)} ${activitySection(prep)}
        ${actor.role === 'analyst' ? '' : saveCard(prep)}
      </div>`,
  );
}

import { activityTitle } from '../../domain/activity-title.ts';
import { RELATIONSHIP_TIERS, TEAM_ROLES, labelOf } from '../../domain/vocab.ts';
import { configuredDateOf } from '../../dates.ts';
import { currentEnrichment } from '../../enrichment/config.ts';
import { sourceLine } from '../../insights/format.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, dealPath, taskPath } from '../paths.ts';
import { card, pill } from './layout-widgets.ts';
import { HIDDEN_EXPOSURE } from './exposure-panel.ts';
import type { Tone } from './layout-widgets.ts';
import type { Prep, PrepActivity, PrepDeal } from './prep-data.ts';
import { emptyRow, loanMoney, longDate, money, summaryList } from './record-layout.ts';
import { whenText } from './timeline.ts';
import { dayTag } from './when.ts';
import { postForm, table } from './widgets.ts';

type Reach = { id: string; name: string; email: string | null; phone: string | null };

/** A person at the meeting with a tap-to-call phone and a tap-to-write email. */
function contactLine(person: Reach): SafeHtml {
  const phone = person.phone ? html`<a href="tel:${person.phone}">${person.phone}</a>` : '';
  const email = person.email ? html`<a href="mailto:${person.email}">${person.email}</a>` : '';
  return html`<div>
    <a href="${contactPath(person.id)}">${person.name}</a>
    <span class="sub">${phone} ${email}</span>
  </div>`;
}

/** The company's address as one line that opens in Maps (a plain link, no map service call). */
function addressItems(company: Prep['company']): { label: string; value: SafeHtml }[] {
  const line = [
    company.street,
    company.city,
    [company.state, company.postal_code].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(', ');
  if (!line) {
    return [];
  }
  const href = `https://maps.apple.com/?q=${encodeURIComponent(line)}`;
  return [{ label: 'Address', value: html`<a href="${href}">${line}</a>` }];
}

/** "Related companies": their names and the household's total, when the company has any. */
function relatedItems(prep: Prep): { label: string; value: SafeHtml }[] {
  if (!prep.related) {
    return [];
  }
  const links = prep.related.companies.map(
    (other) => html`<a href="${companyPath(other.id)}">${other.name}</a>`,
  );
  const names = links.flatMap((link, index) => (index === 0 ? [link] : [', ', link]));
  const total = prep.related.householdCents;
  return [
    {
      label: 'Related companies',
      value: html`${names}${total > 0 ? html` <span class="muted">Household total ${loanMoney(total)}</span>` : ''}`,
    },
  ];
}

/** "Total exposure": the sum and its parts, and the wall notice when some is hidden. */
function exposureItems(prep: Prep): { label: string; value: SafeHtml }[] {
  const { totalCents, bookedCents, pipelineCents, guarantyCents, hidden } = prep.exposure;
  if (totalCents === 0 && !hidden) {
    return [];
  }
  const parts = `Booked ${money(bookedCents)}, pipeline ${money(pipelineCents)}, guaranties ${money(guarantyCents)}`;
  return [
    {
      label: 'Total exposure',
      value: html`${money(totalCents)}
        <span class="muted">${parts}.${hidden ? ` ${HIDDEN_EXPOSURE}` : ''}</span>`,
    },
  ];
}

/** The relationship team and the tier, when the company has them. */
function teamItems(prep: Prep): { label: string; value: string }[] {
  const team = prep.team.map(
    (member) => `${member.display_name} (${labelOf(TEAM_ROLES, member.role)})`,
  );
  const tier = typeof prep.company.tier === 'string' ? prep.company.tier : null;
  return [
    ...(team.length ? [{ label: 'Relationship team', value: team.join(', ') }] : []),
    ...(tier ? [{ label: 'Tier', value: labelOf(RELATIONSHIP_TIERS, tier) }] : []),
  ];
}

/** Last contact, and beside it the next meeting when one is booked. */
function contactItems(prep: Prep): { label: string; value: SafeHtml | string }[] {
  const { last, next } = prep.contact;
  return [
    { label: 'Last contact', value: last ? dayTag(last) : 'Never' },
    ...(next ? [{ label: 'Next meeting', value: dayTag(next) }] : []),
  ];
}

/** The header: the meeting when there is one, the official relationship manager and member since. */
export function headerSection(prep: Prep): SafeHtml {
  const { company, meeting } = prep;
  const items = [
    ...(meeting
      ? [
          { label: 'Meeting', value: meeting.subject, strong: true },
          {
            label: 'When',
            value: html`${whenText(meeting.startAt)}${meeting.minutes ? `, ${meeting.minutes} minutes` : ''}`,
          },
          {
            label: 'From our side',
            value: meeting.crmSide.map((p) => p.name).join(', ') || 'None',
          },
          { label: 'Contacts', value: html`${meeting.contacts.map(contactLine)}` },
        ]
      : []),
    {
      label: 'Company',
      value: html`<a href="${companyPath(company.id)}">${company.legal_name}</a>`,
      strong: true,
    },
    ...relatedItems(prep),
    ...exposureItems(prep),
    ...addressItems(company),
    { label: 'Relationship manager', value: company.owner_name ?? 'Unassigned' },
    ...teamItems(prep),
    ...contactItems(prep),
    {
      label: 'Member since',
      value: company.member_since ? longDate(company.member_since) : 'Not a member',
    },
  ];
  return card('Meeting prep', summaryList(items));
}

/** Each flag with the numbers that raised it and where they came from. */
export function talkingPointsSection(prep: Prep, notes: string[] = []): SafeHtml {
  if (prep.insights.length === 0 && notes.length === 0) {
    return emptyRow('Talking points: nothing stands out from the data on file.');
  }
  const first = notes.map(
    (note) => html`<li class="prep-flag prep-warning"><strong>${note}</strong></li>`,
  );
  const items = prep.insights.map(
    (flag) =>
      html`<li class="prep-flag">
        <strong>${flag.title}</strong>
        <div class="sub">Why: ${flag.why}</div>
        <div class="sub muted">Source: ${flag.source}</div>
      </li>`,
  );
  return card(
    'Talking points',
    html`<ol class="prep-flags">
      ${first}${items}
    </ol>`,
  );
}

export function profileSection(prep: Prep): SafeHtml {
  if (prep.profile.length === 0) {
    return emptyRow('Business profile: nothing recorded yet.');
  }
  const items = prep.profile.map((line) => ({
    label: line.label,
    value: html`${line.value} <span class="muted">${line.source}</span>`,
  }));
  return card('Business profile', summaryList(items));
}

function dealRow(deal: PrepDeal): SafeHtml {
  const next = [deal.next_step, deal.next_step_on ? longDate(deal.next_step_on) : '']
    .filter(Boolean)
    .join(', ');
  return html`<tr>
    <td><a href="${dealPath(deal.id)}">${deal.name}</a></td>
    <td>${deal.stage_name}</td>
    <td>${money(deal.amount_cents)}</td>
    <td>${deal.expected_close_on ? longDate(deal.expected_close_on) : ''}</td>
    <td>${deal.daysInStage}</td>
    <td>${next}</td>
  </tr>`;
}

export function dealsSection(prep: Prep): SafeHtml {
  if (prep.deals.length === 0) {
    return emptyRow('Open deals: none.');
  }
  const headers = ['Deal', 'Stage', 'Amount', 'Expected close', 'Days in stage', 'Next step'];
  return card('Open deals', table(headers, prep.deals.map(dealRow), 'No open deals.', [3, 5]));
}

function activityLine(activity: PrepActivity): SafeHtml {
  return html`<li>
    <span class="muted">${dayTag(activity.occurred_at)}, ${activity.kind}:</span>
    <a href="/activities/${encodeURIComponent(activity.id)}">${activityTitle(activity)}</a>
  </li>`;
}

export function activitySection(prep: Prep): SafeHtml {
  const activity = prep.activities.length
    ? html`<ul>
        ${prep.activities.map(activityLine)}
      </ul>`
    : html`<p class="muted">No activity logged.</p>`;
  const rows = prep.tasks.map(
    (task) =>
      html`<tr>
        <td><a href="${taskPath(task.id)}">${task.title}</a></td>
        <td>${task.due_on ? longDate(task.due_on) : ''}</td>
        <td>${task.owner_name}</td>
      </tr>`,
  );
  const tasks = rows.length
    ? table(['Open task', 'Due', 'Owner'], rows, '')
    : html`<p class="muted">No open tasks.</p>`;
  return card('Recent activity and open tasks', html`${activity}${tasks}`);
}

export function peopleSection(prep: Prep): SafeHtml {
  const rows = prep.people.map(
    (person) =>
      html`<tr>
        <td><a href="${contactPath(person.id)}">${person.name}</a></td>
        <td>${person.title ?? ''}</td>
        <td>${person.roles.join(', ')}</td>
        <td>${person.attending ? pill('At this meeting', 'good') : ''}</td>
      </tr>`,
  );
  return card('People', table(['Name', 'Title', 'Role', ''], rows, 'No people recorded yet.'));
}

const OUTLOOK_TONE: Record<string, Tone> = {
  growing: 'good',
  stable: 'neutral',
  declining: 'warn',
};

function refreshForm(prep: Prep, canRefresh: boolean): SafeHtml | '' {
  const viq = currentEnrichment()?.providers.viq;
  return canRefresh && viq?.info.enabled && prep.company.naics_code ? refreshButton(prep) : '';
}

function refreshButton(prep: Prep): SafeHtml {
  return postForm(
    `${companyPath(prep.company.id)}/refresh-industry`,
    'Refresh industry',
    [html`<input type="hidden" name="to" value="prep" />`],
    undefined,
    { variant: 'secondary', small: true },
  );
}

/** Vertical IQ's outlook, profile and talking points for the company's NAICS code, as the vendor wrote them. */
export function industrySection(prep: Prep, canRefresh: boolean): SafeHtml {
  const { industry } = prep;
  const refresh = refreshForm(prep, canRefresh);
  if (!industry) {
    const why = prep.company.naics_code
      ? 'No industry content has been fetched for this NAICS code yet.'
      : 'Add a NAICS code to the company to see industry content.';
    return card(
      'Industry',
      html`<p class="muted">${why}</p>
        ${refresh}`,
    );
  }
  const points = industry.points.map((point) => html`<li>${point}</li>`);
  const when = sourceLine('Vertical IQ', configuredDateOf(industry.fetched_at));
  return card(
    'Industry',
    html`<p>
        ${industry.outlook ? pill(`Outlook: ${industry.outlook}`, OUTLOOK_TONE[industry.outlook]) : ''}
        <strong>${industry.title || `NAICS ${industry.naics}`}</strong>
        <span class="muted">${when}</span>
      </p>
      <ul>
        ${points}
      </ul>
      ${refresh}`,
  );
}

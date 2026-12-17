import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { configuredDateOf, configuredToday } from '../../dates.ts';
import { daysSinceContact, lastContactSql, nextMeetingSql } from '../../domain/last-contact.ts';
import { teamOf } from '../../domain/company-team.ts';
import { productDealSql } from '../../domain/relationships.ts';
import { dueForTouchClause, tierCadences } from '../../domain/touch.ts';
import { RELATIONSHIP_TIERS, TEAM_ROLES, labelOf } from '../../domain/vocab.ts';
import { dateText } from '../../domain/time-format.ts';
import { formatWholeDollars } from '../../money.ts';
import { tip } from './tip.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { phoneLink } from './contact-links.ts';
import { peopleAtCompany } from './directory-data.ts';
import { nextCompanyKeyDate, whenFromToday } from './company-key-dates.ts';
import { depositsOf } from './prep-facts.ts';
import { managerSourceNote } from './tableau-panel.ts';

/** The company fields the strip reads; the page has loaded them already. */
export type HeaderCompany = {
  id: string;
  owner_name: string | null;
  phone: string | null;
  tier: string | null;
};

/**
 * One figure in the relationship strip. Add an entry to `stripItems` to show another (a tier, say);
 * `phoneOnly` items repeat what the side column shows on a desktop.
 */
type StripItem = {
  label: string;
  value: string | SafeHtml;
  asOf: string;
  tip: string;
  phoneOnly?: boolean;
};

type Context = { db: DatabaseSync; sight: Sight; company: HeaderCompany; today: string };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function managerItem({ db, company }: Context): StripItem {
  return {
    label: 'Relationship manager',
    value: company.owner_name ?? 'Unassigned',
    asOf: managerSourceNote(db, company.id) ?? 'Set in the CRM',
    tip: 'Owns the relationship. Tableau sets it when a feed lists the company.',
  };
}

/** "Tier A", with its cadence and whether the company is due for a touch. */
function tierItem({ db, sight, company, today }: Context): StripItem[] {
  if (!company.tier) {
    return [];
  }
  const cadence = tierCadences(db).find((row) => row.tier === company.tier);
  const due = cadence ? dueNote(db, sight, company.id, today) : '';
  return [
    {
      label: 'Tier',
      value: `Tier ${labelOf(RELATIONSHIP_TIERS, company.tier)}`,
      asOf: cadence ? `A call, meeting or email every ${cadence.cadence_days} days${due}` : '',
      tip: 'Set on the company. Each tier has a contact cadence an admin sets.',
    },
  ];
}

function dueNote(db: DatabaseSync, sight: Sight, companyId: string, today: string): string {
  const clause = dueForTouchClause(db, 'c', today, sight);
  const row = db
    .prepare(`SELECT 1 FROM companies c WHERE c.id = ? AND ${clause.sql}`)
    .get(companyId, ...clause.params);
  return row ? '. Due for a touch' : '';
}

/** The relationship team beside the manager, when there is one: "2 people", names and roles under it. */
function teamItem({ db, sight, company }: Context): StripItem[] {
  const members = teamOf(db, sight, company.id);
  if (members.length === 0) {
    return [];
  }
  return [
    {
      label: 'Team',
      value: `${members.length} ${members.length === 1 ? 'person' : 'people'}`,
      asOf: members
        .map((member) => `${member.display_name}, ${labelOf(TEAM_ROLES, member.role)}`)
        .join('; '),
      tip: 'Who serves the company beside its relationship manager. Being on the team shows no extra deals or loans.',
    },
  ];
}

function depositsItem({ db, sight, company }: Context): StripItem {
  const deposits = depositsOf(db, sight, company.id);
  return {
    label: 'Deposits',
    value: deposits ? formatWholeDollars(deposits.cents) : 'None on file',
    asOf: deposits ? deposits.source : 'No deposit figure from Tableau',
    tip: 'Tableau columns marked as deposits, added up.',
  };
}

function loansItem({ db, sight, company }: Context): StripItem {
  const row = db
    .prepare(
      `SELECT count(*) AS n, COALESCE(SUM(COALESCE(l.current_balance_cents, l.original_amount_cents)), 0) AS cents,
         MAX(l.balance_as_of) AS as_of
       FROM loans l
       WHERE l.borrower_company_id = ? AND l.status = 'booked' AND l.closed_on IS NULL
         AND ${visibleSql(sight, 'loans', 'l')}`,
    )
    .get(company.id) as { n: number; cents: number; as_of: string | null };
  const balances = row.as_of ? `, balances as of ${dateText(row.as_of)}` : '';
  return {
    label: 'Loans',
    value: formatWholeDollars(row.cents),
    asOf: row.n === 0 ? 'No open booked loans' : `${plural(row.n, 'open loan')}${balances}`,
    tip: 'Open booked loans you can see: balance, else original amount.',
  };
}

function pipelineItem({ db, sight, company, today }: Context): StripItem {
  const row = db
    .prepare(
      `SELECT count(*) AS n, COALESCE(SUM(d.amount_cents), 0) AS cents FROM deals d
       WHERE d.company_id = ? AND d.status = 'open' AND ${productDealSql('d')}
         AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(company.id) as { n: number; cents: number };
  return {
    label: 'Open pipeline',
    value: row.n === 0 ? 'No open deals' : formatWholeDollars(row.cents),
    asOf: `${plural(row.n, 'open deal')}, as of ${dateText(today)}`,
    tip: 'Open deals you can see, with their amounts. From this CRM.',
  };
}

function daysAgo(days: number): string {
  if (days <= 0) {
    return 'Today';
  }
  return days === 1 ? 'Yesterday' : `${days} days ago`;
}

function lastContactItem({ db, sight, company, today }: Context): StripItem {
  const row = db
    .prepare(
      `SELECT ${lastContactSql('company', 'c.id', sight)} AS last,
              ${nextMeetingSql('company', 'c.id', sight)} AS next
       FROM companies c WHERE c.id = ?`,
    )
    .get(company.id) as { last: string | null; next: string | null };
  const days = daysSinceContact(row.last, today);
  const last = row.last ? dateText(configuredDateOf(row.last)) : 'No call, meeting or email logged';
  return {
    label: 'Last contact',
    value: days === null ? 'Never' : daysAgo(days),
    asOf: row.next ? `${last}. ${nextMeetingText(row.next)}` : last,
    tip: 'Latest call, meeting or email that has happened. Notes and booked meetings do not count.',
  };
}

/** "Next meeting: Dec 21, 2026", beside a last contact wherever both are shown. */
export function nextMeetingText(stamp: string): string {
  return `Next meeting: ${dateText(configuredDateOf(stamp))}`;
}

function keyDateItem({ db, sight, company, today }: Context): StripItem {
  const next = nextCompanyKeyDate(db, sight, company.id, today);
  return {
    label: 'Next key date',
    value: next ? html`<a href="${next.href}">${dateText(next.on)}</a>` : 'None coming up',
    asOf: next ? `${next.what}, ${whenFromToday(next.on, today).toLowerCase()}` : '',
    tip: 'Next maturity, annual review, relationship review or membership anniversary.',
  };
}

/** The company's phone, else the first current person's, preferring an owner. */
function mainPhone({ db, company }: Context): { number: string; whose: string } | null {
  if (company.phone) {
    return { number: company.phone, whose: 'Company phone' };
  }
  const people = peopleAtCompany(db, company.id).filter((row) => !row.ended_on && row.phone);
  const person = people.find((row) => row.role === 'owner') ?? people[0];
  return person?.phone ? { number: person.phone, whose: person.display_name } : null;
}

function phoneItem(context: Context): StripItem[] {
  const phone = mainPhone(context);
  if (!phone) {
    return [];
  }
  return [
    {
      label: 'Main phone',
      value: phoneLink(phone.number),
      asOf: phone.whose,
      tip: 'Tap to call.',
      phoneOnly: true,
    },
  ];
}

function stripItems(context: Context): StripItem[] {
  return [
    managerItem(context),
    ...teamItem(context),
    ...tierItem(context),
    ...phoneItem(context),
    depositsItem(context),
    loansItem(context),
    pipelineItem(context),
    lastContactItem(context),
    keyDateItem(context),
  ];
}

function itemHtml(item: StripItem): SafeHtml {
  return html`<div class="${item.phoneOnly ? 'strip-item phone-only' : 'strip-item'}">
    <dt>${tip(html`<span class="strip-label">${item.label}</span>`, item.tip, item.label)}</dt>
    <dd>
      <span class="strip-value">${item.value}</span>
      ${item.asOf ? html`<span class="strip-as-of">${item.asOf}</span>` : ''}
    </dd>
  </div>`;
}

/** "How big is this relationship and what is next": the strip under the company's title. */
export function relationshipStrip(
  db: DatabaseSync,
  actor: Actor,
  company: HeaderCompany,
): SafeHtml {
  const context = { db, sight: sightOf(db, actor), company, today: configuredToday() };
  return html`<dl class="relationship-strip" aria-label="Relationship at a glance">
    ${stripItems(context).map(itemHtml)}
  </dl>`;
}

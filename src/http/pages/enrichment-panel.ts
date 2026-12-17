import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { configuredDateOf, configuredToday } from '../../dates.ts';
import { DOES_NOT_FIT, wouldBeRefused } from '../../enrichment/accept.ts';
import { currentEnrichment } from '../../enrichment/config.ts';
import type { ProviderRuntime } from '../../enrichment/config.ts';
import { FIELD_ORDER, PROFILE_FIELDS, domainOf, stateCode } from '../../enrichment/fields.ts';
import { PEOPLE_MAX_UNITS } from '../../commands/enrichment-start.ts';
import { companyQuery, monthOf, unitsUsed } from '../../enrichment/query.ts';
import { outboundRefusal } from '../../enrichment/screen.ts';
import { PROVIDER_IDS, PROVIDER_LABELS } from '../../enrichment/types.ts';
import type { ProviderId } from '../../enrichment/types.ts';
import { formatWholeDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { canWrite, isManager } from './directory-widgets.ts';
import { card } from './layout-widgets.ts';
import { longDate } from './record-layout.ts';
import { postForm, table } from './widgets.ts';

type Fact = {
  id: string;
  provider: ProviderId;
  field: string;
  value_text: string | null;
  value_cents: number | null;
  value_int: number | null;
  fetched_at: string;
  version: number;
};
type Company = Record<string, string | number | null> & { id: string; version: number };
type LastLookup = {
  provider: ProviderId;
  people: number;
  outcome: string;
  message: string;
  started_at: string;
};

function rawValue(fact: Fact): string | number {
  return fact.value_text ?? fact.value_cents ?? fact.value_int ?? '';
}

function shown(fact: Fact): string {
  if (fact.value_cents !== null) {
    return formatWholeDollars(fact.value_cents);
  }
  return String(fact.value_int ?? fact.value_text ?? '');
}

/** What the CRM already holds for a provider value, as the company field it would be accepted into. */
function crmValue(company: Company, fact: Fact): string | number | null {
  const column = PROFILE_FIELDS[fact.field]?.column;
  return column ? (company[column] ?? null) : null;
}

function matches(fact: Fact, crm: string | number | null): boolean {
  if (crm === null || crm === '') {
    return false;
  }
  if (fact.field === 'website_url') {
    return domainOf(String(crm)) === domainOf(fact.value_text);
  }
  if (fact.field === 'naics_codes') {
    return String(fact.value_text).split(',')[0]?.trim() === String(crm);
  }
  if (fact.field === 'state') {
    return stateCode(String(fact.value_text)) === stateCode(String(crm));
  }
  const value = fact.value_cents ?? fact.value_int ?? fact.value_text ?? '';
  return String(value).trim().toLowerCase() === String(crm).trim().toLowerCase();
}

function crmText(fact: Fact, crm: string | number | null): string {
  if (crm === null || crm === '') {
    return '';
  }
  return fact.value_cents !== null ? formatWholeDollars(Number(crm)) : String(crm);
}

function crmNote(fact: Fact, crm: string | number | null, same: boolean): string {
  return same ? 'Matches' : crmText(fact, crm) || 'Not set';
}

function acceptForm(company: Company, fact: Fact): SafeHtml {
  return postForm(
    `${companyPath(company.id)}/profile-facts/${encodeURIComponent(fact.id)}/accept`,
    'Accept',
    [html`<input type="hidden" name="factVersion" value="${fact.version}" />`],
    company.version,
    { small: true },
  );
}

/** Accept where the value differs and would fit; the reason where it would not. */
function acceptCell(
  company: Company,
  fact: Fact,
  mayAccept: boolean,
  same: boolean,
): SafeHtml | '' {
  if (same || !mayAccept) {
    return '';
  }
  return wouldBeRefused(fact.field, rawValue(fact))
    ? html`<span class="muted">${DOES_NOT_FIT}</span>`
    : acceptForm(company, fact);
}

function factRow(company: Company, fact: Fact, mayAccept: boolean): SafeHtml {
  const field = PROFILE_FIELDS[fact.field];
  const crm = crmValue(company, fact);
  const same = matches(fact, crm);
  const accept = field?.column ? acceptCell(company, fact, mayAccept, same) : '';
  const note = field?.column ? crmNote(fact, crm, same) : '';
  return html`<tr>
    <td>${field?.label ?? fact.field}</td>
    <td>${shown(fact)}</td>
    <td>${note}</td>
    <td>${accept}</td>
  </tr>`;
}

function providerSection(company: Company, facts: Fact[], mayAccept: boolean): SafeHtml {
  const first = facts[0] as Fact;
  const label = PROVIDER_LABELS[first.provider];
  const latest =
    facts
      .map((fact) => fact.fetched_at)
      .sort()
      .at(-1) ?? first.fetched_at;
  const order = (fact: Fact) => FIELD_ORDER.indexOf(fact.field);
  const rows = [...facts].sort((a, b) => order(a) - order(b));
  return html`<h3>${label}</h3>
    <p class="muted">${label}, ${longDate(configuredDateOf(latest))}</p>
    ${table(
      ['Field', `${label} says`, 'CRM has', ''],
      rows.map((fact) => factRow(company, fact, mayAccept)),
      '',
    )}`;
}

function sentLine(slot: ProviderRuntime, db: DatabaseSync, companyId: string): string {
  const query = companyQuery(db, companyId);
  const refusal = outboundRefusal(db, companyId, query);
  if (refusal) {
    return `${PROVIDER_LABELS[slot.info.id]} is sent nothing: ${refusal}.`;
  }
  const sent = slot.client?.sent(query) ?? {};
  const fields = Object.entries(sent).map(([name, value]) => `${name} "${value}"`);
  return `${PROVIDER_LABELS[slot.info.id]} is sent: ${fields.join(', ') || 'nothing (the company lacks what it needs)'}.`;
}

function unitsLeft(db: DatabaseSync, slot: ProviderRuntime): string {
  const { monthlyCap, id } = slot.info;
  if (monthlyCap === 0) {
    return 'no monthly limit';
  }
  const left = Math.max(0, monthlyCap - unitsUsed(db, id, monthOf(configuredToday())));
  return `${left} of ${monthlyCap} left this month`;
}

/** Vertical IQ's industry content is per NAICS code, so it is refreshed apart from the company lookup. */
function industryForm(slots: ProviderRuntime[], company: Company): SafeHtml | '' {
  if (!slots.some((slot) => slot.info.id === 'viq') || !company.naics_code) {
    return '';
  }
  return html`<h3>Industry</h3>
    <p class="muted">
      Sends only the NAICS code ${company.naics_code}. The content is on the
      <a href="${companyPath(company.id, '/prep#industry')}">meeting prep sheet</a>.
    </p>
    ${postForm(
      `${companyPath(company.id)}/refresh-industry`,
      'Refresh industry',
      [html`<input type="hidden" name="to" value="company" />`],
      undefined,
      { variant: 'secondary' },
    )}`;
}

/** The Apollo people checkbox: contacts are created, so it says so and what is sent. */
function peopleBox(slots: ProviderRuntime[]): SafeHtml {
  if (!slots.some((slot) => slot.client?.people)) {
    return html``;
  }
  return html`<label
      ><input type="checkbox" name="people" value="1" /> People (Apollo, up to ${PEOPLE_MAX_UNITS}
      units)</label
    >
    <p class="muted">
      People sends only Apollo's organization id and the ids of the people it found. The
      decision-makers it matches become contacts here, marked "Found by Apollo, not yet met".
    </p>`;
}

function lookupForm(db: DatabaseSync, company: Company): SafeHtml {
  const runtime = currentEnrichment();
  const slots = PROVIDER_IDS.map((id) => runtime?.providers[id]).filter(
    (slot): slot is ProviderRuntime => !!slot?.info.enabled,
  );
  if (slots.length === 0) {
    return html`<p class="muted">No enrichment provider is turned on.</p>`;
  }
  const boxes = slots.map(
    (slot) =>
      html`<label
        ><input type="checkbox" name="provider" value="${slot.info.id}" checked />
        ${PROVIDER_LABELS[slot.info.id]} (${unitsLeft(db, slot)})</label
      >`,
  );
  const sent = slots.map((slot) => html`<li>${sentLine(slot, db, company.id)}</li>`);
  return html`<h3>Look up</h3>
    ${postForm(`${companyPath(company.id)}/enrich`, 'Look up', [...boxes, peopleBox(slots)])}
    <ul class="muted">
      ${sent}
    </ul>
    <p class="muted">
      Only the name, website domain, city, state and NAICS code can be sent. Nothing about the
      member, accounts, deals or notes leaves the credit union.
    </p>
    ${industryForm(slots, company)}`;
}

function lastLookups(db: DatabaseSync, companyId: string): LastLookup[] {
  return db
    .prepare(
      `SELECT provider, people, outcome, message, started_at FROM enrichment_lookups
       WHERE company_id = ? AND outcome <> 'pending' AND started_at = (
         SELECT MAX(started_at) FROM enrichment_lookups l
         WHERE l.company_id = enrichment_lookups.company_id AND l.provider = enrichment_lookups.provider
           AND l.people = enrichment_lookups.people AND l.outcome <> 'pending')
       ORDER BY provider, people`,
    )
    .all(companyId) as LastLookup[];
}

/**
 * The Business profile panel: what each provider said about the company, side by side with the CRM's
 * own value, with Accept where they differ. Managers and admins also see the Look up form. Provider
 * facts are directory data, so the panel follows the company's own visibility.
 */
export function companyEnrichmentPanel(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
): SafeHtml | '' {
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as
    Company | undefined;
  const facts = db
    .prepare('SELECT * FROM company_profile_facts WHERE company_id = ? ORDER BY provider')
    .all(companyId) as Fact[];
  const last = lastLookups(db, companyId);
  const mayLookUp = isManager(actor) && !company?.archived_at;
  if (!company || (facts.length === 0 && last.length === 0 && !mayLookUp)) {
    return '';
  }
  const sections = PROVIDER_IDS.map((id) => facts.filter((fact) => fact.provider === id))
    .filter((group) => group.length > 0)
    .map((group) => providerSection(company, group, canWrite(actor)));
  const history = last.map(
    (item) =>
      html`<li>
        ${PROVIDER_LABELS[item.provider]}${item.people ? ' people' : ''},
        ${longDate(configuredDateOf(item.started_at))}: ${item.message || item.outcome}
      </li>`,
  );
  const form = mayLookUp ? lookupForm(db, company) : '';
  const none = facts.length === 0 ? html`<p class="muted">Nothing has been looked up yet.</p>` : '';
  const body = html`${none}${sections}
    <ul class="muted">
      ${history}
    </ul>
    ${form}`;
  return html`<div id="profile">${card('Business profile', body)}</div>`;
}

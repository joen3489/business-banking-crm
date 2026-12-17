import { starButton } from '../favorites.ts';
import type { DatabaseSync } from 'node:sqlite';
import { companyTeamCard } from './company-team-card.ts';
import { reviewCard } from './review-card.ts';
import type { Actor } from '../../auth/actor.ts';
import { COMPANY_ROLES, ENTITY_TYPES, RELATIONSHIP_TIERS, labelOf } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { formatRate } from '../../money.ts';
import type { FieldSpec } from '../forms.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { customDetailsCard, newRecordInputs } from './custom-details.ts';

import { companyManagerControl } from './tableau-panel.ts';
import { relationshipStrip } from './company-header.ts';
import { companyPanels } from './panels.ts';
import { exposureCard } from './exposure-panel.ts';
import { actionBar, openFormLink } from './record-bar.ts';
import { companyCounts } from './record-counts.ts';
import { drawSlots, layoutSections } from './record-sections.ts';
import { relationshipBanner } from './prospect-flag.ts';
import { pipelinesStrip } from './relationship-links.ts';
import type { PanelExtras } from './panels.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { foldCard } from './phone-fold.ts';
import { dateTag } from './when.ts';
import {
  addDetails,
  breadcrumb,
  cancelLink,
  emptyRow,
  money,
  recordColumns,
  recordHeader,
  recordIdentity,
  recordTitle,
  summaryList,
} from './record-layout.ts';
import type { SummaryItem } from './record-layout.ts';
import {
  contactOptions,
  dateField,
  moneyField,
  postForm,
  selectField,
  table,
  textAreaField,
  textField,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';
import { peopleAtCompany } from './directory-data.ts';
import { emailLink, phoneLink } from './contact-links.ts';
import { apolloMarker } from './contact-apollo.ts';
import type { PersonRow } from './directory-data.ts';
import {
  archiveForm,
  canWrite,
  createAnywayField,
  lifecyclePill,
  roleEditForm,
} from './directory-widgets.ts';

type CompanyRow = {
  id: string;
  legal_name: string;
  dba_name: string | null;
  entity_type: string | null;
  tier: string | null;
  next_review_on: string | null;
  naics_code: string | null;
  industry: string | null;
  annual_revenue_cents: number | null;
  employee_count: number | null;
  website: string | null;
  website_domain: string | null;
  founded_year: number | null;
  phone: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  branch_id: string | null;
  branch_name: string | null;
  owner_id: string | null;
  owner_name: string | null;
  lifecycle: string;
  notes: string | null;
  archived_at: string | null;
  version: number;
};

export const COMPANY_SPEC: FieldSpec = {
  legalName: 'text',
  dbaName: 'text',
  entityType: 'text',
  naicsCode: 'text',
  industry: 'text',
  annualRevenueCents: 'dollars',
  employeeCount: 'int',
  website: 'text',
  websiteDomain: 'text',
  foundedYear: 'int',
  phone: 'text',
  street: 'text',
  city: 'text',
  state: 'text',
  postalCode: 'text',
  branchId: 'text',
  notes: 'text',
  tier: 'text',
  nextReviewOn: 'text',
};

export function branchOptions(db: DatabaseSync): Option[] {
  const rows = db
    .prepare('SELECT id, name FROM branches WHERE archived = 0 ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  return rows.map((row) => [row.id, row.name] as const);
}

function companyFields(db: DatabaseSync, existing?: Partial<CompanyRow>): SafeHtml[] {
  const company: Partial<CompanyRow> = existing ?? {};
  const text = (label: string, name: string, value: unknown, max = 200) =>
    textField(label, name, value, { max });
  return [
    textField('Legal name', 'legalName', company.legal_name, { required: true, max: 200 }),
    text('DBA name', 'dbaName', company.dba_name),
    selectField(
      'Entity type',
      'entityType',
      vocabOptions(ENTITY_TYPES, company.entity_type),
      company.entity_type ?? '',
      'Not set',
    ),
    text('NAICS code', 'naicsCode', company.naics_code, 10),
    text('Industry', 'industry', company.industry, 120),
    moneyField('Annual revenue ($)', 'annualRevenueDollars', company.annual_revenue_cents ?? null),
    textField('Employees', 'employeeCount', company.employee_count, { type: 'number', max: 8 }),
    text('Website', 'website', company.website),
    text('Website domain', 'websiteDomain', company.website_domain, 120),
    textField('Founded (year)', 'foundedYear', company.founded_year, { type: 'number', max: 4 }),
    text('Phone', 'phone', company.phone, 40),
    text('Street', 'street', company.street),
    text('City', 'city', company.city, 100),
    text('State', 'state', company.state, 40),
    text('Postal code', 'postalCode', company.postal_code, 20),
    selectField('Branch', 'branchId', branchOptions(db), company.branch_id ?? '', 'No branch'),
    selectField(
      'Relationship tier',
      'tier',
      vocabOptions(RELATIONSHIP_TIERS, company.tier),
      company.tier ?? '',
      'No tier',
    ),
    dateField('Next relationship review', 'nextReviewOn', company.next_review_on ?? ''),
    textAreaField('Notes', 'notes', company.notes, 4000),
  ];
}

/** `?legalName=` fills the name in, as search's "New company" link does. */
export function newCompanyPage(db: DatabaseSync, url?: URL): SafeHtml {
  const legalName = url?.searchParams.get('legalName') ?? undefined;
  const fields = [
    ...companyFields(db, { legal_name: legalName }),
    ...newRecordInputs(db, 'company'),
    ...createAnywayField('/companies'),
  ];
  return layout(
    'New company',
    html`${breadcrumb('Companies', '/companies', 'New company')} ${pageHeader('New company')}
    ${card(
      'Company',
      postForm('/companies', 'Create company', fields, undefined, {
        grid: true,
        extraButton: cancelLink('/companies'),
      }),
    )}`,
  );
}

function loadCompany(db: DatabaseSync, id: string): CompanyRow {
  const row = db
    .prepare(
      `SELECT c.*, b.name AS branch_name, u.display_name AS owner_name
       FROM companies c LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users u ON u.id = c.owner_id WHERE c.id = ?`,
    )
    .get(id) as CompanyRow | undefined;
  if (!row) {
    throw new AppError(404, 'Company not found');
  }
  return row;
}

function personRow(company: CompanyRow, person: PersonRow, writable: boolean): SafeHtml {
  const base = companyPath(company.id, `/people/${encodeURIComponent(person.link_id)}`);
  const end =
    writable && !person.ended_on ? postForm(`${base}/end`, 'End role', [], person.version) : '';
  const edit = writable ? roleEditForm(`${base}/update`, person) : '';
  const period = person.ended_on
    ? html`Ended ${dateTag(person.ended_on)}`
    : dateTag(person.started_on);
  return html`<tr>
    <td class="r-title">
      ${recordIdentity(contactPath(person.contact_id), person.display_name)}${apolloMarker(person)}
    </td>
    <td class="r-end">${labelOf(COMPANY_ROLES, person.role)}</td>
    <td>${person.ownership_bps === null ? '' : formatRate(person.ownership_bps)}</td>
    <td>${period}</td>
    <td class="r-sub">${emailLink(person.email)}</td>
    <td class="r-sub r-strong">${phoneLink(person.phone)}</td>
    ${writable ? html`<td class="r-act">${edit}${end}</td>` : ''}
  </tr>`;
}

function addPersonForm(db: DatabaseSync, company: CompanyRow): SafeHtml {
  const action = companyPath(company.id, '/people');
  const form = postForm(action, 'Add person', [
    selectField('Contact', 'contactId', contactOptions(db), '', 'Choose a contact'),
    selectField('Role', 'role', vocabOptions(COMPANY_ROLES), 'employee'),
    textField('Ownership (%)', 'ownershipBpsPercent', '', { max: 7 }),
    dateField('Started', 'startedOn'),
  ]);
  const create = html`<a href="/contacts/new?companyId=${encodeURIComponent(company.id)}"
    >Add a new contact here</a
  >`;
  const scan = html`<a href="/cards/new?companyId=${encodeURIComponent(company.id)}"
    >Add a card for this company</a
  >`;
  return addDetails({
    id: 'add-person',
    summary: 'Add a person',
    formAction: action,
    body: html`${form}${create} ${scan}`,
  });
}

function peopleCard(db: DatabaseSync, actor: Actor, company: CompanyRow): SafeHtml {
  const writable = canWrite(actor);
  const headers = ['Name', 'Role', 'Ownership', 'Since', 'Email', 'Phone'];
  const rows = peopleAtCompany(db, company.id).map((person) =>
    personRow(company, person, writable),
  );
  const add = writable ? addPersonForm(db, company) : '';
  if (rows.length === 0) {
    return emptyRow('No people recorded yet', add);
  }
  const body = table(
    writable ? [...headers, ''] : headers,
    rows,
    'No people recorded yet.',
    [],
    [],
    {
      className: 'phone-rows',
    },
  );
  return card('People', html`${body}${add}`);
}

/** Only the rows that hold something: an empty label is noise. */
function filled(items: SummaryItem[]): SummaryItem[] {
  return items.filter((item) => String(item.value).trim() !== '');
}

function detailsCard(company: CompanyRow): SafeHtml {
  const address = [company.street, company.city, company.state, company.postal_code];
  const industry = [company.industry, company.naics_code].filter(Boolean).join(' / ');
  return foldCard(
    'Details',
    summaryList(
      filled([
        { label: 'Phone', value: phoneLink(company.phone) },
        { label: 'Address', value: address.filter(Boolean).join(', ') },
        { label: 'Branch', value: company.branch_name ?? '' },
        { label: 'Relationship tier', value: labelOf(RELATIONSHIP_TIERS, company.tier) },
        { label: 'Website', value: company.website ?? '' },
        { label: 'Entity type', value: labelOf(ENTITY_TYPES, company.entity_type) },
        { label: 'Industry', value: industry },
        { label: 'Annual revenue', value: money(company.annual_revenue_cents) },
        { label: 'Employees', value: String(company.employee_count ?? '') },
        { label: 'Founded', value: String(company.founded_year ?? '') },
        { label: 'Notes', value: company.notes ?? '' },
      ]),
    ),
  );
}

function sideColumn(db: DatabaseSync, actor: Actor, company: CompanyRow): SafeHtml[] {
  const more = customDetailsCard(db, actor, 'company', company.id);
  const details = html`${detailsCard(company)}${companyTeamCard(db, actor, company)}
  ${reviewCard(db, actor, company)}`;
  const exposure = exposureCard(db, actor, company.id);
  if (!canWrite(actor)) {
    return [details, exposure, more];
  }
  const base = companyPath(company.id);
  const edit = addDetails({
    id: 'edit',
    summary: 'Edit company',
    formAction: `${base}/update`,
    body: postForm(`${base}/update`, 'Save', companyFields(db, company), company.version),
  });
  const owner = companyManagerControl(db, actor, company);
  const manage = foldCard('Manage company', html`${owner}${edit}${archiveForm(base, company)}`);
  return [details, exposure, more, manage];
}

function companyBar(actor: Actor, id: string, email: SafeHtml | undefined): SafeHtml {
  const writer = canWrite(actor);
  const base = companyPath(id);
  const newDeal = html`<a
    class="button small primary"
    href="/deals/new?companyId=${encodeURIComponent(id)}"
    >New deal</a
  >`;
  const prep = html`<a
    class="button small"
    href="${companyPath(id, '/prep')}"
    aria-label="Meeting prep"
    >Prep</a
  >`;
  const after = html`<a
    class="button small"
    href="/meetings/after?company=${encodeURIComponent(id)}"
    >After the meeting</a
  >`;
  return actionBar('Company actions', [
    writer ? openFormLink(base, 'log-call', 'Log a call') : '',
    writer ? openFormLink(base, 'add-task', 'Add task') : '',
    writer ? newDeal : '',
    writer ? after : '',
    writer ? openFormLink(base, 'refer-out', 'Refer out') : '',
    email ?? '',
    prep,
  ]);
}

export function companyPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  extras: PanelExtras = {},
): SafeHtml {
  const company = loadCompany(db, id);
  const badges = html`${lifecyclePill(company.lifecycle)}${company.archived_at ? pill('Archived', 'warn') : ''}`;
  const slots = drawSlots(db, actor, id, extras, companyPanels);
  const people = {
    info: { id: 'people', label: 'People', nav: true },
    out: peopleCard(db, actor, company),
  };
  const afterTasks = slots.findIndex((slot) => slot.info?.id === 'tasks') + 1;
  slots.splice(afterTasks, 0, people);
  const { nav, body } = layoutSections(slots, companyCounts(db, actor, id));
  return layout(
    recordTitle('Company', company.legal_name),
    html`${extras.notice ?? ''}${recordHeader({
      collection: { label: 'Companies', href: '/companies' },
      title: company.legal_name,
      subtitle: company.dba_name ?? undefined,
      badge: html`${badges}${starButton(db, actor, 'company', id)}`,
      symbol: 'building',
    })}
    ${relationshipBanner(db, actor, id)} ${relationshipStrip(db, actor, company)}
    ${pipelinesStrip(db, actor, id)} ${companyBar(actor, id, extras.email)} ${nav}
    ${recordColumns(body, sideColumn(db, actor, company))}`,
  );
}

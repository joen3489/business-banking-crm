import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { COMPANY_ROLES, DEAL_ROLES, labelOf } from '../../domain/vocab.ts';
import { submittedForm } from '../form-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { contactPath, dealPath } from '../paths.ts';
import { card, pill } from './layout-widgets.ts';
import { addDetails, emptyRow } from './record-layout.ts';
import { createAnywayField } from './directory-widgets.ts';
import { statusPill } from './deal-list-table.ts';
import type { PickerOptions } from './picker.ts';
import {
  checkboxField,
  contactOptions,
  postForm,
  selectField,
  textField,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

type PersonRole = {
  contact_id: string;
  display_name: string;
  role: string;
  email: string | null;
  phone: string | null;
};

type Person = { row: PersonRole; roles: string[] };

const METHOD = `(SELECT value FROM contact_methods m WHERE m.contact_id = k.id AND m.kind = ?
                 ORDER BY m.is_primary DESC, m.created_at LIMIT 1)`;

function primaryOnly(db: DatabaseSync, contactId: string): Person | undefined {
  const row = db
    .prepare(
      `SELECT k.id AS contact_id, k.display_name, NULL AS role, ${METHOD} AS email, ${METHOD} AS phone
       FROM contacts k WHERE k.id = ?`,
    )
    .get('email', 'phone', contactId) as PersonRole | undefined;
  return row ? { row, roles: [] } : undefined;
}

/** The deal's people, plus its primary contact when they hold no role on it. */
function peopleWithPrimary(db: DatabaseSync, deal: DealInfo): Person[] {
  const people = peopleOnDeal(db, deal.id);
  const primaryId = deal.primary_contact_id;
  if (!primaryId || people.some((person) => person.row.contact_id === primaryId)) {
    return people;
  }
  const primary = primaryOnly(db, primaryId);
  return primary ? [primary, ...people] : people;
}

function peopleOnDeal(db: DatabaseSync, dealId: string): Person[] {
  const rows = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} k.id AS contact_id, k.display_name, dc.role, ${METHOD} AS email, ${METHOD} AS phone
       FROM deal_contacts dc JOIN contacts k ON k.id = dc.contact_id
       WHERE dc.deal_id = ? ORDER BY k.display_name COLLATE NOCASE, k.id, dc.created_at, dc.role`,
    )
    .all('email', 'phone', dealId) as PersonRole[];
  const people = new Map<string, Person>();
  for (const row of rows) {
    const person = people.get(row.contact_id) ?? { row, roles: [] };
    person.roles.push(row.role);
    people.set(row.contact_id, person);
  }
  return [...people.values()];
}

function hiddenValue(name: string, value: string): SafeHtml {
  return html`<input type="hidden" name="${name}" value="${value}" />`;
}

function rolePills(dealId: string, contactId: string, roles: string[], writable: boolean) {
  return roles.map((role) => {
    const label = pill(labelOf(DEAL_ROLES, role));
    const remove = writable
      ? postForm(dealPath(dealId, '/contacts/remove'), 'Remove', [
          hiddenValue('contactId', contactId),
          hiddenValue('role', role),
        ])
      : '';
    return html`<div class="deal-role">${label}${remove}</div>`;
  });
}

function personItem(deal: DealInfo, person: Person, writable: boolean): SafeHtml {
  const { row } = person;
  const primary = deal.primary_contact_id === row.contact_id;
  const makePrimary =
    writable && !primary
      ? postForm(
          dealPath(deal.id, '/primary-contact'),
          'Make primary',
          [hiddenValue('contactId', row.contact_id)],
          deal.version,
        )
      : '';
  const reach = [row.email, row.phone].filter(Boolean).join(' · ');
  return html`<li class="deal-person">
    <a href="${contactPath(row.contact_id)}">${row.display_name}</a>
    ${primary ? pill('Primary', 'info') : ''} ${reach ? html`<div class="sub">${reach}</div>` : ''}
    ${rolePills(deal.id, row.contact_id, person.roles, writable)} ${makePrimary}
  </li>`;
}

type DealInfo = {
  id: string;
  version: number;
  company_id: string;
  primary_contact_id: string | null;
};

/** Every contact, with the ones now working at the deal's company first. */
function companyFirstOptions(db: DatabaseSync, companyId: string): Option[] {
  const all = contactOptions(db);
  if ((all as PickerOptions).picker) {
    return all;
  }
  const here = new Set(
    (
      db
        .prepare(
          'SELECT contact_id FROM company_contacts WHERE company_id = ? AND ended_on IS NULL',
        )
        .all(companyId) as { contact_id: string }[]
    ).map((row) => row.contact_id),
  );
  return [...all.filter(([id]) => here.has(id)), ...all.filter(([id]) => !here.has(id))];
}

function newPersonForm(deal: DealInfo): SafeHtml {
  const action = dealPath(deal.id, '/contacts/new');
  return postForm(action, 'Add new person', [
    textField('First name', 'firstName', '', { max: 80, autocomplete: 'off' }),
    textField('Last name', 'lastName', '', { max: 80, autocomplete: 'off' }),
    textField('Title', 'title', '', { max: 120, autocomplete: 'off' }),
    textField('Email', 'email', '', { max: 200, type: 'email' }),
    textField('Phone', 'phone', '', { max: 40, type: 'tel' }),
    selectField(
      'Role at the company',
      'companyRole',
      vocabOptions(COMPANY_ROLES),
      '',
      'From their title',
    ),
    selectField('Role on the deal', 'dealRole', vocabOptions(DEAL_ROLES), '', 'From their title'),
    ...createAnywayField(action),
  ]);
}

function addForm(db: DatabaseSync, deal: DealInfo): SafeHtml {
  const action = dealPath(deal.id, '/contacts');
  const form = postForm(action, 'Add person', [
    selectField(
      'Contact',
      'contactId',
      companyFirstOptions(db, deal.company_id),
      '',
      'Choose a contact',
    ),
    selectField('Role', 'role', vocabOptions(DEAL_ROLES), 'decision_maker'),
    checkboxField('Make primary contact', 'makePrimary', false),
  ]);
  const created = html`<h4>Not in the list? Add them here</h4>
    ${newPersonForm(deal)}
    <p>
      <a href="/contacts/new?companyId=${encodeURIComponent(deal.company_id)}"
        >Open the full new-contact form</a
      >
    </p>`;
  return addDetails({
    id: 'add-person',
    summary: 'Add a person',
    formAction: action,
    requested: submittedForm(dealPath(deal.id, '/contacts/new')) !== undefined,
    body: html`${form}${created}`,
  });
}

/** The people on a deal, grouped by contact with their roles, and the form to add more. */
export function dealContactsPanel(db: DatabaseSync, actor: Actor, dealId: string): SafeHtml | '' {
  const deal = db
    .prepare(
      `SELECT id, version, company_id, primary_contact_id FROM deals d
       WHERE id = ? AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}`,
    )
    .get(dealId) as DealInfo | undefined;
  if (!deal) {
    return '';
  }
  const writable = actor.role !== 'analyst';
  const people = peopleWithPrimary(db, deal).map((person) => personItem(deal, person, writable));
  const add = writable ? addForm(db, deal) : '';
  if (people.length === 0) {
    return emptyRow('Nobody is on this deal yet', add);
  }
  const list = html`<ul class="deal-people">
    ${people}
  </ul>`;
  return card('People on this deal', html`${list}${add}`);
}

type ContactDeal = {
  id: string;
  name: string;
  status: string;
  stage_name: string;
  roles: string | null;
  is_primary: number;
  kind: string;
  company_name: string;
};

function contactDealItem(deal: ContactDeal): SafeHtml {
  const roles = (deal.roles ?? '').split(',').filter(Boolean);
  const pills = roles.map((role) => pill(labelOf(DEAL_ROLES, role)));
  const company = deal.kind === 'relationship' ? `${deal.company_name} · ` : '';
  return html`<li>
    <a href="${dealPath(deal.id)}">${deal.name}</a>
    <span class="sub">${company}${deal.stage_name}</span> ${statusPill(deal.status)}
    ${deal.is_primary ? pill('Primary', 'info') : ''}${pills}
  </li>`;
}

function contactDealList(title: string, deals: ContactDeal[]): SafeHtml | '' {
  return deals.length
    ? html`<h3>${title} (${deals.length})</h3>
        <ul class="deal-people">
          ${deals.map(contactDealItem)}
        </ul>`
    : '';
}

/**
 * The deals a contact is on, with their roles, and those where they are primary; open first. A
 * person may be part of several relationships: those are listed first, apart from product deals.
 */
export function contactDealsPanel(db: DatabaseSync, actor: Actor, contactId: string): SafeHtml {
  const deals = db
    .prepare(
      `SELECT d.id, d.name, d.status, s.name AS stage_name, p.kind, c.legal_name AS company_name,
              (SELECT group_concat(role) FROM deal_contacts x
               WHERE x.deal_id = d.id AND x.contact_id = ?1) AS roles,
              d.primary_contact_id = ?1 AS is_primary
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       JOIN pipelines p ON p.id = d.pipeline_id JOIN companies c ON c.id = d.company_id
       WHERE (d.primary_contact_id = ?1
          OR d.id IN (SELECT deal_id FROM deal_contacts WHERE contact_id = ?1))
          AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}
       ORDER BY d.status <> 'open', d.created_at DESC, d.id`,
    )
    .all(contactId) as ContactDeal[];
  if (deals.length === 0) {
    return emptyRow('Not on any deal');
  }
  const relationships = deals.filter((deal) => deal.kind === 'relationship');
  const products = deals.filter((deal) => deal.kind !== 'relationship');
  return card(
    'Deals',
    html`${contactDealList('Relationships', relationships)}
    ${contactDealList('Product deals', products)}`,
  );
}

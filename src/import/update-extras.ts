import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import { findRow } from '../commands/shared.ts';
import { normalizePhone } from '../domain/normalize.ts';
import { methodValueIssue } from '../commands/directory-links.ts';
import type { Extras } from '../commands/import-extras.ts';
import { ownerTarget } from './mapping-lookup.ts';
import { importedRecord } from './resolve.ts';
import type { ResolveContext } from './resolve.ts';
import type { Kind } from './mappings.ts';
import type { FieldChange } from './update-plan.ts';
import { isRmSetInTableau } from '../tableau/lock.ts';

type Values = Record<string, unknown>;

/** What the update plan collects for the changes beyond plain fields. */
export type ExtrasPlan = {
  extras: Extras;
  changes: FieldChange[];
  conflicts: FieldChange[];
  warnings: string[];
};

export type Sides = {
  recordId: string;
  oldValues: Values;
  newValues: Values;
  oldData: Values;
  newData: Values;
  overwrite: boolean;
};

type Triple = { from: string; to: string; crm: string };

/** A changed value is applied when the CRM still holds the last imported one, kept when a person edited it. */
function decide(
  plan: ExtrasPlan,
  label: string,
  values: Triple,
  sides: Sides,
  show: (value: string) => string = (value) => value,
): boolean {
  const { from, to, crm } = values;
  if (from === to || crm === to || to === '') {
    return false;
  }
  const change = { label, from: show(from), to: show(to), crm: show(crm) };
  if (crm === from || sides.overwrite) {
    plan.changes.push(change);
    return true;
  }
  plan.conflicts.push(change);
  return false;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function userName(db: DatabaseSync, id: string): string {
  const row = db.prepare('SELECT display_name FROM users WHERE id = ?').get(id) as
    { display_name: string } | undefined;
  return row?.display_name ?? id;
}

/** The new owner when the source names one the CRM can place; an unplaced owner is left alone. */
function planOwner(
  context: ResolveContext,
  plan: ExtrasPlan,
  sides: Sides,
  crm: { owner: string; locked: boolean },
) {
  const { db, adminUserId } = context;
  const wanted = text(sides.newValues.ownerEmail);
  if (!wanted) {
    return;
  }
  const to = ownerTarget(db, wanted);
  if (!to) {
    plan.warnings.push(`No user matches the owner "${wanted}"; the owner is kept`);
    return;
  }
  const before = text(sides.oldValues.ownerEmail);
  const from = before ? (ownerTarget(db, before) ?? adminUserId) : '';
  const show = (id: string) => (id ? userName(db, id) : '');
  if (crm.locked && to !== from && to !== crm.owner) {
    plan.warnings.push(`The owner "${wanted}" is not applied: the manager is set in Tableau`);
    return;
  }
  if (decide(plan, 'Owner', { from, to, crm: crm.owner }, sides, show)) {
    plan.extras.ownerId = to;
  }
}

/** A changed `Create Date` replaces the record's created time, as the first import set it. */
function planCreated(plan: ExtrasPlan, sides: Sides, crm: string) {
  const to = text(sides.newValues.createdAt);
  const from = text(sides.oldValues.createdAt);
  if (decide(plan, 'Create Date', { from, to, crm }, sides)) {
    plan.extras.createdAt = to;
  }
}

type DealNow = { stage_id: string; pipeline_id: string; status: string; owner_id: string | null };

function stageName(db: DatabaseSync, id: string): string {
  const row = db.prepare('SELECT name FROM pipeline_stages WHERE id = ?').get(id) as
    { name: string } | undefined;
  return row?.name ?? id;
}

function planStage(context: ResolveContext, plan: ExtrasPlan, sides: Sides, deal: DealNow) {
  const to = text(sides.newData.stageId);
  const from = text(sides.oldData.stageId);
  if (to === from || to === deal.stage_id) {
    return;
  }
  if (deal.status !== 'open') {
    plan.warnings.push('The deal is closed in the CRM; the stage change is not applied');
    return;
  }
  if (sides.newData.pipelineId !== deal.pipeline_id) {
    plan.warnings.push(
      'The deal is in another pipeline in the CRM; the stage change is not applied',
    );
    return;
  }
  const { db } = context;
  const show = (id: string) => stageName(db, id);
  if (decide(plan, 'Stage', { from, to, crm: deal.stage_id }, sides, show)) {
    const { stageKind, closeDate, lostReason, lostDetail } = sides.newData;
    plan.extras.stage = {
      id: to,
      kind: stageKind as 'open' | 'won' | 'lost',
      closedOn: closeDate as string | null,
      lostReason,
      lostDetail,
    } as NonNullable<Extras['stage']>;
  }
}

/** Contacts newly associated in the source are added to the deal; none is ever removed. */
function planDealContacts(db: DatabaseSync, plan: ExtrasPlan, sides: Sides) {
  const had = (sides.oldData.contactIds as string[] | undefined) ?? [];
  const wanted = (sides.newData.contactIds as string[] | undefined) ?? [];
  const roles = (sides.newData.contactRoles ?? {}) as Record<string, string>;
  const onDeal = (id: string) =>
    db
      .prepare(
        `SELECT 1 FROM deal_contacts dc
         WHERE dc.deal_id = ? AND dc.contact_id = ?
           AND ${visibleSql(SYSTEM_SIGHT, 'deal_contacts', 'dc')}`,
      )
      .get(sides.recordId, id) !== undefined;
  const added = wanted.filter((id) => !had.includes(id) && !onDeal(id));
  if (added.length === 0) {
    return;
  }
  plan.extras.dealContacts = added.map((id) => ({ contactId: id, role: roles[id] ?? 'other' }));
  const names = added.map((id) => contactName(db, id)).join(', ');
  plan.changes.push({ label: 'Contacts added', from: '', to: names, crm: '' });
}

function contactName(db: DatabaseSync, id: string): string {
  const row = db.prepare('SELECT display_name FROM contacts WHERE id = ?').get(id) as
    { display_name: string } | undefined;
  return row?.display_name ?? id;
}

function primaryOf(db: DatabaseSync, contactId: string, kind: string): string {
  const row = db
    .prepare(
      'SELECT value_normalized FROM contact_methods WHERE contact_id = ? AND kind = ? AND is_primary = 1',
    )
    .get(contactId, kind) as { value_normalized: string } | undefined;
  return row?.value_normalized ?? '';
}

function planContactMethods(db: DatabaseSync, plan: ExtrasPlan, sides: Sides) {
  const email = text(sides.newValues.email);
  const crmEmail = primaryOf(db, sides.recordId, 'email');
  const emailValues = { from: text(sides.oldValues.email), to: email, crm: crmEmail };
  if (decide(plan, 'Email', emailValues, sides)) {
    plan.extras.email = email;
  }
  const phone = text(sides.newValues.phone);
  const issue = phone ? methodValueIssue('phone', phone) : null;
  if (issue) {
    plan.warnings.push(`Phone "${phone}" is not applied: ${issue}`);
    return;
  }
  const phoneValues = {
    from: normalizePhone(text(sides.oldValues.phone)),
    to: normalizePhone(phone),
    crm: primaryOf(db, sides.recordId, 'phone'),
  };
  if (decide(plan, 'Phone', phoneValues, sides)) {
    plan.extras.phone = phone;
    Object.assign(plan.changes[plan.changes.length - 1] ?? {}, {
      from: text(sides.oldValues.phone),
      to: phone,
    });
  }
}

/** The first company of a `;` list: the one a contact is linked to by a re-import. */
const firstCompanyKey = (value: unknown) => text(value).split(';')[0]?.trim() ?? '';

function planCompanyLink(context: ResolveContext, plan: ExtrasPlan, sides: Sides) {
  const key = firstCompanyKey(sides.newValues.companySourceKey);
  if (!key || key === firstCompanyKey(sides.oldValues.companySourceKey)) {
    return;
  }
  const companyId = importedRecord(context.db, key, 'company');
  if (!companyId) {
    plan.warnings.push(`company ${key} has not been imported; link not added`);
    return;
  }
  const linked = context.db
    .prepare(
      'SELECT 1 FROM company_contacts WHERE company_id = ? AND contact_id = ? AND ended_on IS NULL',
    )
    .get(companyId, sides.recordId);
  if (!linked) {
    plan.extras.companyId = companyId;
    const from = firstCompanyKey(sides.oldValues.companySourceKey);
    plan.changes.push({ label: 'Company link added', from, to: key, crm: '' });
  }
}

const OWNED_TABLES: Partial<Record<Kind, string>> = {
  companies: 'companies',
  contacts: 'contacts',
  deals: 'deals',
};
type OwnedNow = { owner_id: string | null; created_at: string };

/** Owners, stages, deal contacts, contact emails and phones and company links on a changed row. */
export function planExtras(
  context: ResolveContext,
  kind: Kind,
  sides: Sides,
  plan: ExtrasPlan,
): void {
  const { db } = context;
  const table = OWNED_TABLES[kind];
  const crm = table
    ? (findRow(db, table, sides.recordId) as (DealNow & OwnedNow) | undefined)
    : undefined;
  if (crm && table) {
    const locked = kind === 'companies' && isRmSetInTableau(db, sides.recordId);
    planOwner(context, plan, sides, { owner: crm.owner_id ?? '', locked });
    planCreated(plan, sides, crm.created_at);
  }
  if (kind === 'deals' && crm) {
    planStage(context, plan, sides, crm);
    planDealContacts(db, plan, sides);
  }
  if (kind === 'contacts') {
    planContactMethods(db, plan, sides);
    planCompanyLink(context, plan, sides);
  }
}

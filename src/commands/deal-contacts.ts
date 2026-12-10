import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { DEAL_ROLES, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { WRITERS, idField, refuseIf, requireRow, updateRow, versionOf } from './shared.ts';
import type { Row } from './shared.ts';

type DealLinkRow = Row & { primary_contact_id: string | null };
type RoleLink = { dealId: string; contactId: string; role: string };

const roleField = vocabField(DEAL_ROLES);
const DEFAULT_PRIMARY_ROLE = 'decision_maker';

function requireActiveContact(db: DatabaseSync, contactId: string): void {
  const contact = requireRow<{ archived_at: string | null }>(db, 'contacts', contactId, 'Contact');
  if (contact.archived_at) {
    throw new AppError(409, 'This contact is archived');
  }
}

function linkId(link: RoleLink): string {
  return `${link.dealId}/${link.contactId}/${link.role}`;
}

function hasAnyRole(db: DatabaseSync, dealId: string, contactId: string): boolean {
  const found = db
    .prepare(`SELECT ${SIGHT_CHECKED} 1 FROM deal_contacts WHERE deal_id = ? AND contact_id = ?`)
    .get(dealId, contactId);
  return found !== undefined;
}

function insertRole(db: DatabaseSync, link: RoleLink, actorId: string, now: string): AuditEntry {
  db.prepare(
    `${SIGHT_CHECKED} INSERT INTO deal_contacts (deal_id, contact_id, role, created_by, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(link.dealId, link.contactId, link.role, actorId, now);
  const after = {
    deal_id: link.dealId,
    contact_id: link.contactId,
    role: link.role,
    created_by: actorId,
    created_at: now,
  };
  return { recordType: 'deal_contact', recordId: linkId(link), before: null, after };
}

/** Points the deal at its primary contact (or none) and returns the audit entry for the deal row. */
function writePrimary(
  db: DatabaseSync,
  deal: DealLinkRow,
  contactId: string | null,
  now: string,
): AuditEntry {
  updateRow(db, 'deals', deal.id, now, { primary_contact_id: contactId });
  const after = requireRow<DealLinkRow>(db, 'deals', deal.id, 'Deal');
  return { recordType: 'deal', recordId: deal.id, before: deal, after };
}

const add = defineCommand({
  schema: z.strictObject({
    dealId: idField,
    contactId: idField,
    role: roleField,
    makePrimary: z.boolean().optional(),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const deal = requireRow<DealLinkRow>(db, 'deals', input.dealId, 'Deal');
    requireActiveContact(db, input.contactId);
    refuseIf(
      db,
      `SELECT ${SIGHT_CHECKED} 1 FROM deal_contacts WHERE deal_id = ? AND contact_id = ? AND role = ?`,
      [input.dealId, input.contactId, input.role],
      409,
      'That contact already has this role on the deal',
    );
    const entry = insertRole(db, input, actor.id, now);
    const makesPrimary = input.makePrimary && deal.primary_contact_id !== input.contactId;
    const related = makesPrimary ? [writePrimary(db, deal, input.contactId, now)] : [];
    return { ...entry, result: { id: entry.recordId }, related };
  },
});

const remove = defineCommand({
  schema: z.strictObject({ dealId: idField, contactId: idField, role: roleField }),
  roles: WRITERS,
  handler: ({ db, input, now }) => {
    const deal = requireRow<DealLinkRow>(db, 'deals', input.dealId, 'Deal');
    const removed = db
      .prepare(
        `DELETE ${SIGHT_CHECKED} FROM deal_contacts WHERE deal_id = ? AND contact_id = ? AND role = ?`,
      )
      .run(input.dealId, input.contactId, input.role);
    if (removed.changes === 0) {
      throw new AppError(404, 'That contact does not have this role on the deal');
    }
    const lostPrimary =
      deal.primary_contact_id === input.contactId && !hasAnyRole(db, input.dealId, input.contactId);
    const related = lostPrimary ? [writePrimary(db, deal, null, now)] : [];
    const id = linkId(input);
    return {
      recordType: 'deal_contact',
      recordId: id,
      before: { deal_id: input.dealId, contact_id: input.contactId, role: input.role },
      after: null,
      result: { id },
      related,
    };
  },
});

const setPrimary = defineCommand({
  schema: z.strictObject({
    id: idField,
    contactId: idField,
    // Adds a contact who is not on the deal yet, as a decision maker, instead of refusing.
    addIfMissing: z.boolean().optional(),
  }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, actor, input, now }) => {
    const deal = requireRow<DealLinkRow>(db, 'deals', input.id, 'Deal');
    requireActiveContact(db, input.contactId);
    const onDeal = hasAnyRole(db, input.id, input.contactId);
    if (!onDeal && !input.addIfMissing) {
      throw new AppError(409, 'Add this contact to the deal before making them primary');
    }
    if (onDeal && deal.primary_contact_id === input.contactId) {
      throw new AppError(409, 'That contact is already the primary contact');
    }
    const link = { dealId: input.id, contactId: input.contactId, role: DEFAULT_PRIMARY_ROLE };
    const related = onDeal ? [] : [insertRole(db, link, actor.id, now)];
    const entry = writePrimary(db, deal, input.contactId, now);
    const version = (entry.after as Row).version;
    return { ...entry, result: { id: deal.id, version }, related };
  },
});

/** B3b: this module's commands, spread into the registry in index.ts. */
export const dealContactCommands: CommandRegistry = {
  'dealContact.add': add,
  'dealContact.remove': remove,
  'deal.setPrimaryContact': setPrimary,
};

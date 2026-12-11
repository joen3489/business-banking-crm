import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { WRITERS, idField, reload, requireRow, updateRow, versionOf } from './shared.ts';
import type { Row } from './shared.ts';

type FoundRow = Row & { found_by: string | null; met_at: string | null };

function requireApolloContact(row: FoundRow): void {
  if (row.found_by !== 'apollo') {
    throw new AppError(409, 'Only a contact found by Apollo needs this');
  }
}

/** A banker has met the contact Apollo found, so the contact may be put in a sequence. */
export const contactMarkMet = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('contacts'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<FoundRow>(db, 'contacts', input.id, 'Contact');
    requireApolloContact(before);
    if (before.met_at) {
      throw new AppError(409, 'This contact is already marked as met');
    }
    updateRow(db, 'contacts', input.id, now, { met_at: now, met_by: actor.id });
    return reload(db, 'contacts', 'contact', input.id, before);
  },
});

/**
 * A banker gives a short reason for contacting someone Apollo found, before having met them. Who
 * recorded it and when are kept, and the audit entry shows the change.
 */
export const contactRecordBusinessPurpose = defineCommand({
  schema: z.strictObject({ id: idField, reason: z.string().trim().min(10).max(500) }),
  roles: WRITERS,
  currentVersion: versionOf('contacts'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<FoundRow>(db, 'contacts', input.id, 'Contact');
    requireApolloContact(before);
    updateRow(db, 'contacts', input.id, now, {
      business_purpose: input.reason,
      purpose_by: actor.id,
      purpose_at: now,
    });
    return reload(db, 'contacts', 'contact', input.id, before);
  },
});

export const contactMetCommands: CommandRegistry = {
  'contact.markMet': contactMarkMet,
  'contact.recordBusinessPurpose': contactRecordBusinessPurpose,
};

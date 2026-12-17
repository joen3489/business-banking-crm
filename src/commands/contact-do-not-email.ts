import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  idField,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

type FlagRow = Row & { do_not_email_at: string | null };

/**
 * The contact asked not to be emailed. Sequences stop at their next claim and skip the contact on
 * enrolment, and Compose refuses their addresses. Who set it, when and the note are kept.
 */
export const contactSetDoNotEmail = defineCommand({
  schema: z.strictObject({ id: idField, note: optionalText(500) }),
  roles: WRITERS,
  currentVersion: versionOf('contacts'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<FlagRow>(db, 'contacts', input.id, 'Contact');
    if (before.do_not_email_at) {
      throw new AppError(409, 'This contact is already marked Do not email');
    }
    updateRow(db, 'contacts', input.id, now, {
      do_not_email_at: now,
      do_not_email_by: actor.id,
      do_not_email_note: input.note,
    });
    return reload(db, 'contacts', 'contact', input.id, before);
  },
});

/** Email is allowed again: a short note says why (the contact asked to hear from us again). */
export const contactClearDoNotEmail = defineCommand({
  schema: z.strictObject({ id: idField, note: z.string().trim().min(3).max(500) }),
  roles: WRITERS,
  currentVersion: versionOf('contacts'),
  handler: ({ db, input, now }) => {
    const before = requireRow<FlagRow>(db, 'contacts', input.id, 'Contact');
    if (!before.do_not_email_at) {
      throw new AppError(409, 'This contact is not marked Do not email');
    }
    updateRow(db, 'contacts', input.id, now, {
      do_not_email_at: null,
      do_not_email_by: null,
      do_not_email_note: input.note,
    });
    return reload(db, 'contacts', 'contact', input.id, before);
  },
});

export const contactDoNotEmailCommands: CommandRegistry = {
  'contact.setDoNotEmail': contactSetDoNotEmail,
  'contact.clearDoNotEmail': contactClearDoNotEmail,
};

import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { isEmail, normalizeEmail } from '../domain/normalize.ts';

const MAX_RECIPIENTS = 20;

/** Addresses typed or picked, split on commas, semicolons and line breaks; lowercased, once each. */
export function parseAddresses(text: string): string[] {
  const parts = text
    .split(/[,;\n]+/)
    .map((part) => normalizeEmail(/<([^>]+)>/.exec(part)?.[1] ?? part))
    .filter(Boolean);
  return [...new Set(parts)];
}

function isContactAddress(db: DatabaseSync, address: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM contact_methods cm JOIN contacts c ON c.id = cm.contact_id
         WHERE cm.kind = 'email' AND cm.value_normalized = ? AND c.archived_at IS NULL`,
      )
      .get(address) !== undefined
  );
}

function isStaffAddress(db: DatabaseSync, address: string): boolean {
  return (
    db.prepare("SELECT 1 FROM users WHERE lower(email) = ? AND status = 'active'").get(address) !==
    undefined
  );
}

/**
 * The CRM sends only to contacts: every To address must be a contact's email, and Cc may also be
 * a staff member. Anything else is refused in plain words before Microsoft is called.
 */
export function requireKnownRecipients(db: DatabaseSync, to: string[], cc: string[]): void {
  if (to.length === 0) {
    throw new AppError(400, 'Add at least one recipient in To');
  }
  if (to.length + cc.length > MAX_RECIPIENTS) {
    throw new AppError(400, `Send to at most ${MAX_RECIPIENTS} people at a time`);
  }
  for (const address of [...to, ...cc]) {
    if (!isEmail(address)) {
      throw new AppError(400, `“${address}” is not an email address`);
    }
  }
  const toStrangers = to.filter((address) => !isContactAddress(db, address));
  const ccStrangers = unknownCc(db, cc);
  if (toStrangers.length > 0) {
    throw new AppError(
      400,
      `The CRM sends only to contacts. Add ${[...toStrangers, ...ccStrangers].join(', ')} as a contact first.`,
    );
  }
  if (ccStrangers.length > 0) {
    throw new AppError(
      400,
      `${ccStrangers.join(', ')} is not a contact. Choose "Add as contact and send" to add them to the record's company and send.`,
    );
  }
}

/** Cc addresses that are neither a contact nor a staff member. */
export function unknownCc(db: DatabaseSync, cc: string[]): string[] {
  return cc.filter((address) => !isContactAddress(db, address) && !isStaffAddress(db, address));
}

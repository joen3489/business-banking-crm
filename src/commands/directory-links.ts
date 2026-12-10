import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { COMPANY_ROLES, vocabField } from '../domain/vocab.ts';
import { isEmail, normalizeEmail, normalizePhone } from '../domain/normalize.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry } from './gateway.ts';
import { nullable } from './directory-shared.ts';
import { contactMethodClearBounce } from './method-bounce.ts';
import {
  idField,
  insertRow,
  optionalDate,
  optionalText,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
  WRITERS,
} from './shared.ts';
import type { Row } from './shared.ts';

const METHOD_KINDS = ['email', 'phone'] as const;
type MethodKind = (typeof METHOD_KINDS)[number];
type MethodRow = Row & {
  contact_id: string;
  kind: MethodKind;
  is_primary: number;
  value_normalized: string;
};

const MIN_PHONE_DIGITS = 7;

/** What is wrong with a typed email or phone, or null when it is fine. */
export function methodValueIssue(kind: MethodKind, value: string): string | null {
  if (kind === 'email') {
    return isEmail(value) ? null : 'Enter an email address like name@example.com';
  }
  return normalizePhone(value).length >= MIN_PHONE_DIGITS ? null : 'Enter a phone number';
}

export const emailInput = nullable(z.string().trim().max(200).refine(isEmail, 'must be an email'));
export const phoneInput = nullable(
  z
    .string()
    .trim()
    .max(40)
    .refine((value) => normalizePhone(value).length >= MIN_PHONE_DIGITS, 'must be a phone number'),
);

function normalizedValue(kind: MethodKind, value: string): string {
  return kind === 'email' ? normalizeEmail(value) : normalizePhone(value);
}

/** Adds an email or phone; the first of its kind on the contact becomes primary. */
export function insertMethod(
  db: DatabaseSync,
  now: string,
  contact: { id: string; kind: MethodKind; value: string; label?: string | null },
): string {
  const hasPrimary = db
    .prepare('SELECT 1 FROM contact_methods WHERE contact_id = ? AND kind = ? AND is_primary = 1')
    .get(contact.id, contact.kind);
  return insertRow(db, 'contact_methods', now, {
    contact_id: contact.id,
    kind: contact.kind,
    label: contact.label ?? null,
    value: contact.value.trim(),
    value_normalized: normalizedValue(contact.kind, contact.value),
    is_primary: hasPrimary ? 0 : 1,
  });
}

const methodAddSchema = z
  .strictObject({
    contactId: idField,
    kind: z.enum(METHOD_KINDS),
    value: z.string().trim().min(1).max(200),
    label: optionalText(40),
  })
  .superRefine((input, context) => {
    const issue = methodValueIssue(input.kind, input.value);
    if (issue) {
      context.addIssue({ code: 'custom', path: ['value'], message: issue });
    }
  });

const contactMethodAdd = defineCommand({
  schema: methodAddSchema,
  roles: WRITERS,
  handler: ({ db, input, now }) => {
    requireRow<Row>(db, 'contacts', input.contactId, 'Contact');
    const id = insertMethod(db, now, { ...input, id: input.contactId });
    return reload(db, 'contact_methods', 'contact_method', id, null);
  },
});

const contactMethodUpdate = defineCommand({
  schema: z.strictObject({
    id: idField,
    value: z.string().trim().min(1).max(200),
    label: optionalText(40),
  }),
  roles: WRITERS,
  currentVersion: versionOf('contact_methods'),
  handler: ({ db, input, now }) => {
    const before = requireRow<MethodRow>(db, 'contact_methods', input.id, 'Contact method');
    const issue = methodValueIssue(before.kind, input.value);
    if (issue) {
      throw new AppError(400, issue);
    }
    const normalized = normalizedValue(before.kind, input.value);
    updateRow(db, 'contact_methods', input.id, now, {
      value: input.value,
      label: input.label,
      value_normalized: normalized,
      ...(normalized === before.value_normalized ? {} : { bounced_at: null }),
    });
    return reload(db, 'contact_methods', 'contact_method', input.id, before);
  },
});

function changePrimary(db: DatabaseSync, now: string, id: string, isPrimary: 0 | 1): AuditEntry {
  const before = requireRow<MethodRow>(db, 'contact_methods', id, 'Contact method');
  updateRow(db, 'contact_methods', id, now, { is_primary: isPrimary });
  const after = requireRow<Row>(db, 'contact_methods', id, 'Contact method');
  return { recordType: 'contact_method', recordId: id, before, after };
}

const contactMethodMakePrimary = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('contact_methods'),
  handler: ({ db, input, now }) => {
    const row = requireRow<MethodRow>(db, 'contact_methods', input.id, 'Contact method');
    if (row.is_primary === 1) {
      return reload(db, 'contact_methods', 'contact_method', row.id, row);
    }
    const previous = db
      .prepare(
        'SELECT id FROM contact_methods WHERE contact_id = ? AND kind = ? AND is_primary = 1',
      )
      .get(row.contact_id, row.kind) as { id: string } | undefined;
    const related = previous ? [changePrimary(db, now, previous.id, 0)] : [];
    const made = changePrimary(db, now, row.id, 1);
    return { ...made, result: { id: row.id, version: row.version + 1 }, related };
  },
});

const contactMethodRemove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('contact_methods'),
  handler: ({ db, input, now }) => {
    const before = requireRow<MethodRow>(db, 'contact_methods', input.id, 'Contact method');
    db.prepare('DELETE FROM contact_methods WHERE id = ?').run(input.id);
    const next = before.is_primary
      ? (db
          .prepare(
            `SELECT id FROM contact_methods WHERE contact_id = ? AND kind = ?
             ORDER BY created_at, id LIMIT 1`,
          )
          .get(before.contact_id, before.kind) as { id: string } | undefined)
      : undefined;
    const related = next ? [changePrimary(db, now, next.id, 1)] : [];
    return { ...outcome('contact_method', input.id, before, null), related };
  },
});

type LinkRow = Row & { started_on: string | null; ended_on: string | null };
const ownershipInput = nullable(z.number().int().min(0).max(10000));
const roleInput = vocabField(COMPANY_ROLES);

const companyContactAdd = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    contactId: idField,
    role: roleInput,
    ownershipBps: ownershipInput,
    startedOn: optionalDate,
  }),
  roles: WRITERS,
  handler: ({ db, input, now }) => {
    requireRow<Row>(db, 'companies', input.companyId, 'Company');
    requireRow<Row>(db, 'contacts', input.contactId, 'Contact');
    const id = insertRow(db, 'company_contacts', now, {
      company_id: input.companyId,
      contact_id: input.contactId,
      role: input.role,
      ownership_bps: input.ownershipBps,
      started_on: input.startedOn,
    });
    return reload(db, 'company_contacts', 'company_contact', id, null);
  },
});

const companyContactEnd = defineCommand({
  schema: z.strictObject({ id: idField, endedOn: optionalDate }),
  roles: WRITERS,
  currentVersion: versionOf('company_contacts'),
  handler: ({ db, input, now }) => {
    const before = requireRow<LinkRow>(db, 'company_contacts', input.id, 'Role');
    if (before.ended_on) {
      throw new AppError(409, 'That role has already ended');
    }
    const endedOn = input.endedOn ?? now.slice(0, 10);
    if (before.started_on && endedOn < before.started_on) {
      throw new AppError(400, 'A role cannot end before it started');
    }
    updateRow(db, 'company_contacts', input.id, now, { ended_on: endedOn });
    return reload(db, 'company_contacts', 'company_contact', input.id, before);
  },
});

const companyContactUpdate = defineCommand({
  schema: z.strictObject({
    id: idField,
    role: roleInput,
    ownershipBps: ownershipInput,
    startedOn: optionalDate,
  }),
  roles: WRITERS,
  currentVersion: versionOf('company_contacts'),
  handler: ({ db, input, now }) => {
    const before = requireRow<LinkRow>(db, 'company_contacts', input.id, 'Role');
    updateRow(db, 'company_contacts', input.id, now, {
      role: input.role,
      ownership_bps: input.ownershipBps,
      started_on: input.startedOn,
    });
    return reload(db, 'company_contacts', 'company_contact', input.id, before);
  },
});

export const directoryLinkCommands = {
  'contactMethod.add': contactMethodAdd,
  'contactMethod.update': contactMethodUpdate,
  'contactMethod.remove': contactMethodRemove,
  'contactMethod.makePrimary': contactMethodMakePrimary,
  'contactMethod.clearBounce': contactMethodClearBounce,
  'companyContact.add': companyContactAdd,
  'companyContact.end': companyContactEnd,
  'companyContact.update': companyContactUpdate,
};

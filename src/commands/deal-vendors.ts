import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { configuredToday } from '../dates.ts';
import { VENDOR_CATEGORIES, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import { resolveVendorContact } from './vendor-contacts.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  idField,
  insertRow,
  isoDate,
  nonNegativeCents,
  optionalDate,
  optionalId,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

type EngagementRow = Row & {
  deal_id: string;
  vendor_id: string;
  category: string;
  contact_id: string | null;
  ordered_on: string;
  received_on: string | null;
  fee_cents: number | null;
  status: string;
};

const optionalFee = nonNegativeCents.nullish().transform((value) => value ?? null);

function requireEngagement(db: DatabaseSync, id: string): EngagementRow {
  return requireRow<EngagementRow>(db, 'deal_vendors', id, 'Vendor engagement');
}

function requireOpen(row: EngagementRow): void {
  if (row.status !== 'ordered') {
    throw new AppError(409, `This engagement is already ${row.status}`);
  }
}

const newContactName = optionalText(120);

/** A vendor that may be engaged: not "do not use", and working in the category. */
function requireEngageable(db: DatabaseSync, vendorId: string, category: string): void {
  const vendor = db
    .prepare(
      `SELECT v.status, c.legal_name FROM vendors v JOIN companies c ON c.id = v.company_id
       WHERE v.id = ?`,
    )
    .get(vendorId) as { status: string; legal_name: string } | undefined;
  if (!vendor) {
    throw new AppError(404, 'Vendor not found');
  }
  if (vendor.status === 'do_not_use') {
    throw new AppError(409, `${vendor.legal_name} is marked do not use and cannot be engaged`);
  }
  requireWorks(db, vendorId, category, vendor.legal_name);
}

/** The vendor must work in the category (an engagement's category can only move within these). */
function requireWorks(db: DatabaseSync, vendorId: string, category: string, name?: string): void {
  const works = db
    .prepare('SELECT 1 FROM vendor_categories WHERE vendor_id = ? AND category = ?')
    .get(vendorId, category);
  if (!works) {
    const label =
      name ??
      (
        db
          .prepare(
            'SELECT c.legal_name FROM vendors v JOIN companies c ON c.id = v.company_id WHERE v.id = ?',
          )
          .get(vendorId) as { legal_name: string }
      ).legal_name;
    throw new AppError(400, `${label} does not work in that category`);
  }
}

const add = defineCommand({
  schema: z.strictObject({
    dealId: idField,
    vendorId: idField,
    category: vocabField(VENDOR_CATEGORIES),
    contactId: optionalId,
    newContactName,
    orderedOn: optionalDate,
    feeCents: optionalFee,
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    requireRow(db, 'deals', input.dealId, 'Deal');
    requireEngageable(db, input.vendorId, input.category);
    const contact = resolveVendorContact(db, actor, now, input.vendorId, input);
    const id = insertRow(db, 'deal_vendors', now, {
      deal_id: input.dealId,
      vendor_id: input.vendorId,
      category: input.category,
      contact_id: contact.contactId,
      ordered_on: input.orderedOn ?? configuredToday(),
      fee_cents: input.feeCents,
      status: 'ordered',
      created_by: actor.id,
    });
    return { ...reload(db, 'deal_vendors', 'deal_vendor', id, null), related: contact.related };
  },
});

const update = defineCommand({
  schema: z.strictObject({
    id: idField,
    category: vocabField(VENDOR_CATEGORIES).optional(),
    contactId: optionalId,
    newContactName,
    orderedOn: isoDate,
    feeCents: optionalFee,
  }),
  roles: WRITERS,
  currentVersion: versionOf('deal_vendors'),
  handler: ({ db, actor, input, now }) => {
    const before = requireEngagement(db, input.id);
    if (before.status === 'cancelled') {
      throw new AppError(409, 'A cancelled engagement cannot be changed');
    }
    if (before.received_on !== null && input.orderedOn > before.received_on) {
      throw new AppError(400, 'The report cannot be ordered after it was received');
    }
    const category = input.category ?? before.category;
    if (category !== before.category) {
      requireWorks(db, before.vendor_id, category);
    }
    const keep = input.contactId !== null && input.contactId === before.contact_id;
    const contact = keep
      ? { contactId: input.contactId, related: [] }
      : resolveVendorContact(db, actor, now, before.vendor_id, input);
    updateRow(db, 'deal_vendors', input.id, now, {
      category,
      contact_id: contact.contactId,
      ordered_on: input.orderedOn,
      fee_cents: input.feeCents,
    });
    return {
      ...reload(db, 'deal_vendors', 'deal_vendor', input.id, before),
      related: contact.related,
    };
  },
});

const receive = defineCommand({
  schema: z.strictObject({ id: idField, receivedOn: isoDate, feeCents: optionalFee }),
  roles: WRITERS,
  currentVersion: versionOf('deal_vendors'),
  handler: ({ db, input, now }) => {
    const before = requireEngagement(db, input.id);
    requireOpen(before);
    if (input.receivedOn < before.ordered_on) {
      throw new AppError(400, 'The report cannot be received before it was ordered');
    }
    updateRow(db, 'deal_vendors', input.id, now, {
      status: 'received',
      received_on: input.receivedOn,
      fee_cents: input.feeCents ?? before.fee_cents,
    });
    return reload(db, 'deal_vendors', 'deal_vendor', input.id, before);
  },
});

const cancel = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('deal_vendors'),
  handler: ({ db, input, now }) => {
    const before = requireEngagement(db, input.id);
    requireOpen(before);
    updateRow(db, 'deal_vendors', input.id, now, { status: 'cancelled' });
    return reload(db, 'deal_vendors', 'deal_vendor', input.id, before);
  },
});

export const dealVendorCommands: CommandRegistry = {
  'dealVendor.add': add,
  'dealVendor.update': update,
  'dealVendor.receive': receive,
  'dealVendor.cancel': cancel,
};

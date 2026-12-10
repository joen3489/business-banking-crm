import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { activeChoices } from '../domain/choices.ts';
import { VENDOR_CATEGORIES } from '../domain/vocab.ts';
import { VENDOR_STATUSES } from '../domain/vendors.ts';
import { AppError } from '../errors.ts';
import { dealVendorCommands } from './deal-vendors.ts';
import { defineCommand } from './gateway.ts';
import { closeStaleReviewTasks, vendorReviewCommands } from './vendor-reviews.ts';
import type { CommandRegistry, HandlerOutcome } from './gateway.ts';
import {
  MANAGERS,
  WRITERS,
  idField,
  insertRow,
  optionalDate,
  optionalText,
  requireRow,
  updateRow,
} from './shared.ts';
import type { Row } from './shared.ts';

export type VendorRow = Row & {
  company_id: string;
  status: string;
  review_on: string | null;
  notes: string | null;
};

const statusField = z.enum(VENDOR_STATUSES.map(([key]) => key) as [string, ...string[]]);
const categoriesField = z.array(z.string().min(1)).min(1, 'Choose at least one category').max(12);

export function vendorOfCompany(db: DatabaseSync, companyId: string): VendorRow {
  const row = db.prepare('SELECT * FROM vendors WHERE company_id = ?').get(companyId) as
    VendorRow | undefined;
  if (!row) {
    throw new AppError(404, 'This company is not a vendor');
  }
  return row;
}

export function categoriesOf(db: DatabaseSync, vendorId: string): string[] {
  const rows = db
    .prepare('SELECT category FROM vendor_categories WHERE vendor_id = ? ORDER BY category')
    .all(vendorId) as { category: string }[];
  return rows.map((row) => row.category);
}

/** Current categories, plus any the vendor already holds that were archived since. */
function checkCategories(categories: string[], held: string[]): string[] {
  const unique = [...new Set(categories)].sort();
  const active = activeChoices(VENDOR_CATEGORIES).map(([key]) => key);
  const bad = unique.filter((key) => !active.includes(key) && !held.includes(key));
  if (bad.length > 0) {
    throw new AppError(400, `Not a current vendor category: ${bad.join(', ')}`);
  }
  return unique;
}

function writeCategories(db: DatabaseSync, vendorId: string, categories: string[]): void {
  db.prepare('DELETE FROM vendor_categories WHERE vendor_id = ?').run(vendorId);
  const insert = db.prepare('INSERT INTO vendor_categories (vendor_id, category) VALUES (?, ?)');
  for (const category of categories) {
    insert.run(vendorId, category);
  }
}

function snapshot(db: DatabaseSync, id: string): Row & { categories: string[] } {
  const row = requireRow<Row>(db, 'vendors', id, 'Vendor');
  return { ...row, categories: categoriesOf(db, id) };
}

function outcomeOf(
  id: string,
  before: Row | null,
  after: Row & { categories: string[] },
): HandlerOutcome {
  return {
    recordType: 'vendor',
    recordId: id,
    before,
    after,
    result: { id, version: after.version },
  };
}

function vendorVersion(db: DatabaseSync, input: { companyId: string }): number | undefined {
  const row = db
    .prepare('SELECT version FROM vendors WHERE company_id = ?')
    .get(input.companyId) as { version: number } | undefined;
  return row?.version;
}

const create = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    categories: categoriesField,
    status: statusField.default('approved'),
    reviewOn: optionalDate,
    notes: optionalText(2000),
  }),
  roles: MANAGERS,
  handler: ({ db, actor, input, now }) => {
    const company = requireRow<{ archived_at: string | null }>(
      db,
      'companies',
      input.companyId,
      'Company',
    );
    if (company.archived_at) {
      throw new AppError(409, 'This company is archived');
    }
    if (db.prepare('SELECT 1 FROM vendors WHERE company_id = ?').get(input.companyId)) {
      throw new AppError(409, 'This company is already a vendor');
    }
    const categories = checkCategories(input.categories, []);
    const id = insertRow(db, 'vendors', now, {
      company_id: input.companyId,
      status: input.status,
      review_on: input.reviewOn,
      notes: input.notes,
      created_by: actor.id,
    });
    writeCategories(db, id, categories);
    return outcomeOf(id, null, snapshot(db, id));
  },
});

const update = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    categories: categoriesField,
    notes: optionalText(2000),
  }),
  roles: WRITERS,
  currentVersion: vendorVersion,
  handler: ({ db, input, now }) => {
    const vendor = vendorOfCompany(db, input.companyId);
    const before = snapshot(db, vendor.id);
    const categories = checkCategories(input.categories, before.categories);
    writeCategories(db, vendor.id, categories);
    updateRow(db, 'vendors', vendor.id, now, { notes: input.notes });
    return outcomeOf(vendor.id, before, snapshot(db, vendor.id));
  },
});

const setStatus = defineCommand({
  schema: z.strictObject({ companyId: idField, status: statusField, reviewOn: optionalDate }),
  roles: MANAGERS,
  currentVersion: vendorVersion,
  handler: ({ db, input, now }) => {
    const vendor = vendorOfCompany(db, input.companyId);
    const before = snapshot(db, vendor.id);
    updateRow(db, 'vendors', vendor.id, now, { status: input.status, review_on: input.reviewOn });
    const closed = closeStaleReviewTasks(db, vendor.id, now);
    return { ...outcomeOf(vendor.id, before, snapshot(db, vendor.id)), related: closed };
  },
});

export const vendorCommands: CommandRegistry = {
  'vendor.create': create,
  'vendor.update': update,
  'vendor.setStatus': setStatus,
  ...dealVendorCommands,
  ...vendorReviewCommands,
};

import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { ENTITY_TYPES, COMPANY_ROLES, RELATIONSHIP_TIERS, vocabField } from '../domain/vocab.ts';
import { normalizeEmail, normalizeName } from '../domain/normalize.ts';
import { customOnCreate, withCustomValues } from './custom-values.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { assertActiveUser, assertExists, assertMayAssign, nullable } from './directory-shared.ts';
import { assertRmNotFromTableau } from './tableau-rm.ts';
import { directoryLinkCommands, emailInput, insertMethod, phoneInput } from './directory-links.ts';
import {
  idField,
  insertRow,
  isoDate,
  nonNegativeCents,
  optionalId,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
  WRITERS,
} from './shared.ts';
import type { Row } from './shared.ts';

type OwnedRow = Row & { owner_id: string | null; archived_at: string | null };

/** The hint a refused duplicate carries; the create forms look for it to show "Create anyway". */
export const CREATE_ANYWAY = 'Tick "Create anyway" to add it as a separate record.';

export const companyFields = {
  legalName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((name) => normalizeName(name).length > 0, 'must contain letters or numbers'),
  dbaName: optionalText(200),
  entityType: nullable(vocabField(ENTITY_TYPES)),
  naicsCode: optionalText(10).refine(
    (code) => code === null || /^\d{2,6}$/.test(code),
    'must be a NAICS code of 2 to 6 digits',
  ),
  industry: optionalText(120),
  annualRevenueCents: nullable(nonNegativeCents),
  employeeCount: nullable(z.number().int().min(0).max(10_000_000)),
  website: optionalText(200),
  /** Left out of a request, these two keep their stored value; null clears them. */
  websiteDomain: z
    .string()
    .trim()
    .max(120)
    .nullish()
    .transform((value) => (value === undefined ? undefined : value || null)),
  foundedYear: z.number().int().min(1600).max(2200).nullish(),
  phone: optionalText(40),
  street: optionalText(200),
  city: optionalText(100),
  state: optionalText(40),
  postalCode: optionalText(20),
  branchId: optionalId,
  notes: optionalText(4000),
  /** The relationship tier. Left out of a request it keeps its stored value; null clears it. */
  tier: vocabField(RELATIONSHIP_TIERS).nullish(),
  /** The next relationship review. Left out of a request it keeps its stored value; null clears it. */
  nextReviewOn: isoDate.nullish(),
};
type CompanyFields = z.output<z.ZodObject<typeof companyFields>>;

function companyColumns(input: CompanyFields) {
  return {
    legal_name: input.legalName,
    dba_name: input.dbaName,
    name_normalized: normalizeName(input.legalName),
    entity_type: input.entityType,
    naics_code: input.naicsCode,
    industry: input.industry,
    annual_revenue_cents: input.annualRevenueCents,
    employee_count: input.employeeCount,
    website: input.website,
    ...(input.websiteDomain === undefined ? {} : { website_domain: input.websiteDomain }),
    ...(input.foundedYear === undefined ? {} : { founded_year: input.foundedYear }),
    phone: input.phone,
    street: input.street,
    city: input.city,
    state: input.state,
    postal_code: input.postalCode,
    branch_id: input.branchId,
    notes: input.notes,
    ...(input.tier === undefined ? {} : { tier: input.tier }),
    ...(input.nextReviewOn === undefined ? {} : { next_review_on: input.nextReviewOn }),
  };
}

function refuseDuplicateCompany(db: DatabaseSync, name: string): void {
  const found = db
    .prepare(
      'SELECT id, legal_name FROM companies WHERE name_normalized = ? AND archived_at IS NULL',
    )
    .get(normalizeName(name)) as { id: string; legal_name: string } | undefined;
  if (found) {
    throw new AppError(
      409,
      `A company named "${found.legal_name}" already exists. ${CREATE_ANYWAY}`,
      undefined,
      undefined,
      { type: 'company', id: found.id },
    );
  }
}

const companyCreate = defineCommand({
  schema: z.strictObject({
    ...companyFields,
    confirmDuplicate: z.boolean().default(false),
    custom: customOnCreate,
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (!input.confirmDuplicate) {
      refuseDuplicateCompany(db, input.legalName);
    }
    assertExists(db, 'branches', input.branchId, 'branch');
    const id = insertRow(db, 'companies', now, {
      ...companyColumns(input),
      owner_id: actor.role === 'banker' ? actor.id : null,
      created_by: actor.id,
    });
    const created = reload(db, 'companies', 'company', id, null);
    return withCustomValues(db, created, 'company', input.custom, now);
  },
});

const companyUpdate = defineCommand({
  schema: z.strictObject({ id: idField, ...companyFields }),
  roles: WRITERS,
  currentVersion: versionOf('companies'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'companies', input.id, 'Company');
    assertExists(db, 'branches', input.branchId, 'branch');
    updateRow(db, 'companies', input.id, now, companyColumns(input));
    return reload(db, 'companies', 'company', input.id, before);
  },
});

const contactFields = {
  firstName: optionalText(80),
  lastName: optionalText(80),
  title: optionalText(120),
  notes: optionalText(4000),
};
type ContactFields = { firstName: string | null; lastName: string | null };

function hasName(input: ContactFields): boolean {
  return Boolean(input.firstName || input.lastName);
}

function contactColumns(input: ContactFields & { title: string | null; notes: string | null }) {
  const displayName = [input.firstName, input.lastName].filter(Boolean).join(' ');
  return {
    first_name: input.firstName ?? '',
    last_name: input.lastName ?? '',
    display_name: displayName,
    name_normalized: normalizeName(displayName),
    title: input.title,
    notes: input.notes,
  };
}

function refuseDuplicateContact(db: DatabaseSync, email: string | null): void {
  if (!email) {
    return;
  }
  const found = db
    .prepare(
      `SELECT c.id, c.display_name FROM contact_methods m JOIN contacts c ON c.id = m.contact_id
       WHERE m.kind = 'email' AND m.value_normalized = ? AND c.archived_at IS NULL LIMIT 1`,
    )
    .get(normalizeEmail(email)) as { id: string; display_name: string } | undefined;
  if (found) {
    throw new AppError(
      409,
      `${found.display_name} already has the email ${email}. ${CREATE_ANYWAY}`,
      undefined,
      undefined,
      { type: 'contact', id: found.id },
    );
  }
}

const contactCreate = defineCommand({
  schema: z
    .strictObject({
      ...contactFields,
      email: emailInput,
      phone: phoneInput,
      companyId: optionalId,
      role: nullable(vocabField(COMPANY_ROLES)),
      confirmDuplicate: z.boolean().default(false),
      custom: customOnCreate,
    })
    .refine(hasName, { message: 'Enter a first or last name', path: ['lastName'] }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (!input.confirmDuplicate) {
      refuseDuplicateContact(db, input.email);
    }
    assertExists(db, 'companies', input.companyId, 'company');
    const id = insertRow(db, 'contacts', now, {
      ...contactColumns(input),
      owner_id: actor.role === 'banker' ? actor.id : null,
      created_by: actor.id,
    });
    for (const [kind, value] of [
      ['email', input.email],
      ['phone', input.phone],
    ] as const) {
      if (value) {
        insertMethod(db, now, { id, kind, value });
      }
    }
    if (input.companyId) {
      insertRow(db, 'company_contacts', now, {
        company_id: input.companyId,
        contact_id: id,
        role: input.role ?? 'other',
      });
    }
    const created = reload(db, 'contacts', 'contact', id, null);
    return withCustomValues(db, created, 'contact', input.custom, now);
  },
});

const contactUpdate = defineCommand({
  schema: z
    .strictObject({ id: idField, ...contactFields })
    .refine(hasName, { message: 'Enter a first or last name', path: ['lastName'] }),
  roles: WRITERS,
  currentVersion: versionOf('contacts'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'contacts', input.id, 'Contact');
    updateRow(db, 'contacts', input.id, now, contactColumns(input));
    return reload(db, 'contacts', 'contact', input.id, before);
  },
});

/** `company.setOwner` and `contact.setOwner`: managers assign; a banker takes an unowned record. */
function setOwnerCommand(table: string, type: string, label: string) {
  return defineCommand({
    schema: z.strictObject({ id: idField, ownerId: optionalId }),
    roles: WRITERS,
    currentVersion: versionOf(table),
    handler: ({ db, actor, input, now }) => {
      const before = requireRow<OwnedRow>(db, table, input.id, label);
      assertMayAssign(actor, before.owner_id, input.ownerId);
      if (table === 'companies') {
        assertRmNotFromTableau(db, actor, input.id);
      }
      assertActiveUser(db, input.ownerId);
      updateRow(db, table, input.id, now, { owner_id: input.ownerId });
      return reload(db, table, type, input.id, before);
    },
  });
}

/** `.archive` hides a record from lists; `.restore` brings it back. Nothing is deleted. */
function archiveCommand(table: string, type: string, label: string, archive: boolean) {
  return defineCommand({
    schema: z.strictObject({ id: idField }),
    roles: WRITERS,
    currentVersion: versionOf(table),
    handler: ({ db, input, now }) => {
      const before = requireRow<OwnedRow>(db, table, input.id, label);
      if ((before.archived_at !== null) === archive) {
        throw new AppError(409, `${label} is already ${archive ? 'archived' : 'active'}`);
      }
      updateRow(db, table, input.id, now, { archived_at: archive ? now : null });
      return reload(db, table, type, input.id, before);
    },
  });
}

export const directoryCommands: CommandRegistry = {
  'company.create': companyCreate,
  'company.update': companyUpdate,
  'company.setOwner': setOwnerCommand('companies', 'company', 'Company'),
  'company.archive': archiveCommand('companies', 'company', 'Company', true),
  'company.restore': archiveCommand('companies', 'company', 'Company', false),
  'contact.create': contactCreate,
  'contact.update': contactUpdate,
  'contact.setOwner': setOwnerCommand('contacts', 'contact', 'Contact'),
  'contact.archive': archiveCommand('contacts', 'contact', 'Contact', true),
  'contact.restore': archiveCommand('contacts', 'contact', 'Contact', false),
  ...directoryLinkCommands,
};

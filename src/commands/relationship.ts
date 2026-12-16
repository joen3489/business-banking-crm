import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { COMPANY_ROLES, DEAL_ROLES, ENTITY_TYPES, PRODUCTS, vocabField } from '../domain/vocab.ts';
import { defaultProductOf } from '../domain/products.ts';
import { AppError } from '../errors.ts';
import { nullable } from './directory-shared.ts';
import { emailInput, phoneInput } from './directory-links.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerContext } from './gateway.ts';
import {
  WRITERS,
  idField,
  optionalCount,
  optionalDate,
  optionalId,
  optionalText,
  requireRow,
} from './shared.ts';
import type { Row } from './shared.ts';

const DEFAULT_COMPANY_ROLE = 'other';
const DEFAULT_PRIMARY_DEAL_ROLE = 'decision_maker';
const DEFAULT_SECOND_DEAL_ROLE = 'guarantor';

const companyFields = z.strictObject({
  legalName: z.string().trim().min(1).max(200),
  entityType: nullable(vocabField(ENTITY_TYPES)),
  industry: optionalText(120),
  website: optionalText(200),
  phone: optionalText(40),
  confirmDuplicate: z.boolean().default(false),
});

const personFields = z.strictObject({
  contactId: optionalId,
  firstName: optionalText(80),
  lastName: optionalText(80),
  title: optionalText(120),
  email: emailInput,
  phone: phoneInput,
  companyRole: nullable(vocabField(COMPANY_ROLES)),
  dealRole: nullable(vocabField(DEAL_ROLES)),
  confirmDuplicate: z.boolean().default(false),
});

const dealFields = z.strictObject({
  pipelineId: idField,
  name: optionalText(200),
  // Left out: the pipeline's first product.
  product: vocabField(PRODUCTS).nullish(),
  requestedAmountCents: optionalCount,
  expectedCloseOn: optionalDate,
});

type Person = z.output<typeof personFields>;

const hasIdentity = (person: Person) =>
  Boolean(person.contactId || person.firstName || person.lastName);

const person = personFields.refine(hasIdentity, {
  message: 'Pick a contact or enter a name',
  path: ['lastName'],
});

const schema = z
  .strictObject({
    companyId: optionalId,
    company: companyFields.nullish().transform((value) => value ?? null),
    primary: person,
    second: person.nullish().transform((value) => value ?? null),
    deal: dealFields.nullish().transform((value) => value ?? null),
    referralSourceId: optionalId,
    referredOn: optionalDate,
  })
  .refine((input) => (input.companyId === null) !== (input.company === null), {
    message: 'Pick a company or enter a new one',
    path: ['companyId'],
  })
  .refine((input) => input.referralSourceId === null || input.deal !== null, {
    message: 'A referral source needs a deal to attach to. Choose a pipeline or clear the source',
    path: ['referralSourceId'],
  });

type Input = z.output<typeof schema>;
type Context = HandlerContext<Input>;
type Created = { id: string; version: number };

type Steps = { entries: AuditEntry[]; context: Context };

/** Runs one existing command inside this transaction and keeps its audit rows. */
function nested(steps: Steps, command: string, input: unknown, version?: number): Created {
  const { db, actor, now, registry } = steps.context;
  const done = runNested(db, actor, command, registry!, input, version, now);
  const { recordType, recordId, before, after } = done;
  steps.entries.push({ recordType, recordId, before, after }, ...(done.related ?? []));
  return done.result as Created;
}

/** A new company is managed by whoever creates it; company.create already does that for bankers. */
function companyIdOf(steps: Steps, input: Input): string {
  const { db, actor } = steps.context;
  if (input.companyId) {
    return requireRow<Row>(db, 'companies', input.companyId, 'Company').id;
  }
  const created = nested(steps, 'company.create', input.company);
  const owner = requireRow<Row & { owner_id: string | null }>(
    db,
    'companies',
    created.id,
    'Company',
  );
  if (owner.owner_id === null) {
    nested(steps, 'company.setOwner', { id: created.id, ownerId: actor.id }, created.version);
  }
  return created.id;
}

function isCurrentlyLinked(db: DatabaseSync, companyId: string, contactId: string): boolean {
  const found = db
    .prepare(
      'SELECT 1 FROM company_contacts WHERE company_id = ? AND contact_id = ? AND ended_on IS NULL',
    )
    .get(companyId, contactId);
  return found !== undefined;
}

/** True when the contact currently works at some company other than this one. */
function worksElsewhere(db: DatabaseSync, companyId: string, contactId: string): boolean {
  const found = db
    .prepare(
      `SELECT 1 FROM company_contacts
       WHERE contact_id = ? AND company_id <> ? AND ended_on IS NULL`,
    )
    .get(contactId, companyId);
  return found !== undefined;
}

function contactIdOf(steps: Steps, companyId: string, who: Person): string {
  const role = who.companyRole ?? DEFAULT_COMPANY_ROLE;
  if (!who.contactId) {
    const { contactId, companyRole, dealRole, ...fields } = who;
    void [contactId, companyRole, dealRole];
    return nested(steps, 'contact.create', { ...fields, companyId, role }).id;
  }
  const found = requireRow<{ archived_at: string | null }>(
    steps.context.db,
    'contacts',
    who.contactId,
    'Contact',
  );
  if (found.archived_at) {
    throw new AppError(409, 'This contact is archived');
  }
  // A contact from another firm (a CPA, an attorney) joins the deal only, never this company.
  const db = steps.context.db;
  if (
    !isCurrentlyLinked(db, companyId, who.contactId) &&
    !worksElsewhere(db, companyId, who.contactId)
  ) {
    nested(steps, 'companyContact.add', { companyId, contactId: who.contactId, role });
  }
  return who.contactId;
}

type DealLinks = { dealId: string; contactId: string; role: string; makePrimary: boolean };

function addToDeal(steps: Steps, links: DealLinks): void {
  nested(steps, 'dealContact.add', links);
}

function requireTwoPeople(input: Input): void {
  const second = input.second?.contactId;
  if (second && second === input.primary.contactId) {
    throw new AppError(400, 'Choose two different people');
  }
}

/** Opens the deal and gives the people their roles on it; the first person is its primary contact. */
function openDeal(steps: Steps, input: Input, people: { companyId: string; ids: string[] }) {
  const fields = input.deal!;
  const product = fields.product ?? defaultProductOf(steps.context.db, fields.pipelineId);
  const deal = nested(steps, 'deal.create', { ...fields, product, companyId: people.companyId });
  if (input.referralSourceId) {
    const { referralSourceId, referredOn } = input;
    nested(steps, 'deal.setReferral', { id: deal.id, referralSourceId, referredOn }, deal.version);
  }
  const [primaryId, secondId] = people.ids;
  const primaryRole = input.primary.dealRole ?? DEFAULT_PRIMARY_DEAL_ROLE;
  addToDeal(steps, {
    dealId: deal.id,
    contactId: primaryId!,
    role: primaryRole,
    makePrimary: true,
  });
  if (secondId) {
    const role = input.second?.dealRole ?? DEFAULT_SECOND_DEAL_ROLE;
    addToDeal(steps, { dealId: deal.id, contactId: secondId, role, makePrimary: false });
  }
  return deal;
}

/** The company, its people and the deal in one transaction; every row has its own audit entry. */
const create = defineCommand({
  schema,
  roles: WRITERS,
  handler: (context) => {
    const { input } = context;
    requireTwoPeople(input);
    const steps: Steps = { entries: [], context };
    const companyId = companyIdOf(steps, input);
    const ids = [input.primary, input.second]
      .filter((person): person is Person => person !== null)
      .map((person) => contactIdOf(steps, companyId, person));
    const deal = input.deal ? openDeal(steps, input, { companyId, ids }) : null;
    const [first, ...rest] = steps.entries;
    const result = {
      id: deal?.id ?? companyId,
      companyId,
      dealId: deal?.id ?? null,
      contactId: ids[0],
    };
    return { ...first!, result, related: rest };
  },
});

export const relationshipCommands: CommandRegistry = { 'relationship.create': create };

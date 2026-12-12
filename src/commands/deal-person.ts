import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { companyRoleFromTitle, dealRoleFromTitle } from '../domain/after-meeting.ts';
import { COMPANY_ROLES, DEAL_ROLES, vocabField } from '../domain/vocab.ts';
import { nullable } from './directory-shared.ts';
import { emailInput, phoneInput } from './directory-links.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { WRITERS, idField, optionalText, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

/** A new person met at a company: the fields of the inline "Add a person" and "Someone new you met" forms. */
export const newPersonFields = {
  firstName: optionalText(80),
  lastName: optionalText(80),
  title: optionalText(120),
  email: emailInput,
  phone: phoneInput,
  companyRole: nullable(vocabField(COMPANY_ROLES)),
  dealRole: nullable(vocabField(DEAL_ROLES)),
  confirmDuplicate: z.boolean().default(false),
};

export type NewPerson = {
  firstName: string | null;
  lastName: string | null;
  title: string | null;
  email: string | null;
  phone: string | null;
  companyRole: string | null;
  dealRole: string | null;
  confirmDuplicate: boolean;
};

export type Steps = {
  db: DatabaseSync;
  actor: Actor;
  now: string;
  registry: CommandRegistry;
  entries: AuditEntry[];
};

/** Runs one existing command inside the caller's transaction and keeps its audit entries. */
export function nestedStep(steps: Steps, command: string, input: unknown, version?: number) {
  const { db, actor, now, registry } = steps;
  const done = runNested(db, actor, command, registry, input, version, now);
  const { recordType, recordId, before, after } = done;
  steps.entries.push({ recordType, recordId, before, after }, ...(done.related ?? []));
  return done.result as { id: string; version: number };
}

export type AddedPerson = { contactId: string; dealRole: string | null };

/**
 * Creates the person at the company through the directory's duplicate guard, then puts them on the
 * deal. Roles left empty follow the job title; no one silently becomes an Employee.
 */
export function addNewPerson(
  steps: Steps,
  where: { companyId: string; dealId: string | null },
  person: NewPerson,
): AddedPerson {
  const { companyRole, dealRole, ...fields } = person;
  const created = nestedStep(steps, 'contact.create', {
    ...fields,
    companyId: where.companyId,
    role: companyRole ?? companyRoleFromTitle(person.title),
  });
  if (!where.dealId) {
    return { contactId: created.id, dealRole: null };
  }
  const role = dealRole ?? dealRoleFromTitle(person.title);
  nestedStep(steps, 'dealContact.add', { dealId: where.dealId, contactId: created.id, role });
  return { contactId: created.id, dealRole: role };
}

const addNew = defineCommand({
  schema: z
    .strictObject({ dealId: idField, ...newPersonFields })
    .refine((input) => input.firstName || input.lastName, {
      message: 'Enter a first or last name',
      path: ['lastName'],
    }),
  roles: WRITERS,
  handler: ({ db, actor, input, now, registry }) => {
    const deal = requireRow<Row & { company_id: string }>(db, 'deals', input.dealId, 'Deal');
    const steps: Steps = { db, actor, now, registry: registry!, entries: [] };
    const { dealId, ...person } = input;
    const added = addNewPerson(steps, { companyId: deal.company_id, dealId }, person);
    const [first, ...related] = steps.entries;
    return { ...first!, related, result: { id: added.contactId, version: 1 } };
  },
});

export const dealPersonCommands: CommandRegistry = { 'dealContact.addNew': addNew };

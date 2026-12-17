import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { MAX_CARD_NOTE } from '../domain/card-parse.ts';
import { normalizeEmail, normalizePhone } from '../domain/normalize.ts';
import { AppError } from '../errors.ts';
import { eventFields } from './events.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerContext } from './gateway.ts';
import { WRITERS, isoDate, optionalDate, optionalId, optionalText, requireRow } from './shared.ts';
import type { Row } from './shared.ts';
import { dateText } from '../domain/time-format.ts';

const text = (max: number) => z.string().trim().min(1).max(max);

const newCompany = z.strictObject({
  legalName: text(200),
  website: optionalText(200),
  phone: optionalText(40),
  street: optionalText(200),
  city: optionalText(100),
  state: optionalText(40),
  postalCode: optionalText(20),
  confirmDuplicate: z.boolean().default(false),
});

const schema = z
  .strictObject({
    contactId: optionalId,
    firstName: optionalText(80),
    lastName: optionalText(80),
    title: optionalText(120),
    emails: z.array(text(200)).max(6).default([]),
    phones: z
      .array(z.strictObject({ value: text(40), label: z.enum(['mobile', 'work']).nullish() }))
      .max(6)
      .default([]),
    companyId: optionalId,
    company: newCompany.nullish().transform((value) => value ?? null),
    eventId: optionalId,
    newEvent: z
      .strictObject({ name: eventFields.name, heldOn: isoDate, location: optionalText(120) })
      .nullish()
      .transform((value) => value ?? null),
    note: optionalText(MAX_CARD_NOTE),
    followUpOn: optionalDate,
    followUpTitle: optionalText(200),
    confirmDuplicate: z.boolean().default(false),
  })
  .refine((input) => input.contactId || input.firstName || input.lastName, {
    message: 'Enter a first or last name',
    path: ['lastName'],
  })
  .refine((input) => !(input.companyId && input.company), {
    message: 'Pick a company or enter a new one, not both',
    path: ['companyId'],
  })
  .refine((input) => !(input.eventId && input.newEvent), {
    message: 'Pick an event or enter a new one, not both',
    path: ['eventId'],
  });

type Input = z.output<typeof schema>;
type Steps = { entries: AuditEntry[]; context: HandlerContext<Input> };
type Made = { id: string; version: number };
type ContactRow = Row & {
  first_name: string;
  last_name: string;
  display_name: string;
  title: string | null;
  notes: string | null;
  archived_at: string | null;
};

/** Runs one existing command inside this transaction and keeps its audit rows. */
function nested(steps: Steps, command: string, input: unknown, version?: number): Made {
  const { db, actor, now, registry } = steps.context;
  const done = runNested(db, actor, command, registry!, input, version, now);
  const { recordType, recordId, before, after } = done;
  steps.entries.push({ recordType, recordId, before, after }, ...(done.related ?? []));
  return done.result as Made;
}

function companyIdOf(steps: Steps, input: Input): string | null {
  if (input.company) {
    return nested(steps, 'company.create', input.company).id;
  }
  const { db } = steps.context;
  return input.companyId ? requireRow<Row>(db, 'companies', input.companyId, 'Company').id : null;
}

function isLinked(db: DatabaseSync, companyId: string, contactId: string): boolean {
  return (
    db
      .prepare(
        'SELECT 1 FROM company_contacts WHERE company_id = ? AND contact_id = ? AND ended_on IS NULL',
      )
      .get(companyId, contactId) !== undefined
  );
}

function heldValues(db: DatabaseSync, contactId: string, kind: 'email' | 'phone'): Set<string> {
  const rows = db
    .prepare(
      'SELECT value_normalized AS value FROM contact_methods WHERE contact_id = ? AND kind = ?',
    )
    .all(contactId, kind) as { value: string }[];
  return new Set(rows.map((row) => row.value));
}

/** Adds the emails and phones the contact does not already have; an existing value is never touched. */
function addMethods(steps: Steps, input: Input, contactId: string): void {
  const { db } = steps.context;
  const emails = heldValues(db, contactId, 'email');
  const phones = heldValues(db, contactId, 'phone');
  for (const value of input.emails) {
    if (!emails.has(normalizeEmail(value))) {
      emails.add(normalizeEmail(value));
      nested(steps, 'contactMethod.add', { contactId, kind: 'email', value });
    }
  }
  for (const phone of input.phones) {
    if (!phones.has(normalizePhone(phone.value))) {
      phones.add(normalizePhone(phone.value));
      const { value, label } = phone;
      nested(steps, 'contactMethod.add', { contactId, kind: 'phone', value, label });
    }
  }
}

type Existing = { id: string; extraNote: string | null };

/** A chosen contact gains what the card adds. A different title is noted, never written over. */
function updateExisting(steps: Steps, input: Input): Existing {
  const { db } = steps.context;
  const row = requireRow<ContactRow>(db, 'contacts', input.contactId!, 'Contact');
  if (row.archived_at) {
    throw new AppError(409, 'This contact is archived');
  }
  let extraNote: string | null = null;
  if (input.title && !row.title) {
    const { id, first_name: firstName, last_name: lastName, notes } = row;
    const fields = { id, firstName: firstName || null, lastName: lastName || null, notes };
    nested(steps, 'contact.update', { ...fields, title: input.title }, row.version);
  } else if (input.title && row.title !== input.title) {
    extraNote = `Title on the card: ${input.title}`;
  }
  addMethods(steps, input, row.id);
  return { id: row.id, extraNote };
}

function createContact(steps: Steps, input: Input, companyId: string | null): string {
  const { firstName, lastName, title, confirmDuplicate } = input;
  const email = input.emails[0] ?? null;
  const made = nested(steps, 'contact.create', {
    firstName,
    lastName,
    title,
    email,
    companyId,
    role: 'other',
    confirmDuplicate,
  });
  addMethods(steps, { ...input, emails: input.emails.slice(1) }, made.id);
  return made.id;
}

function eventIdOf(steps: Steps, input: Input): string | null {
  return input.newEvent ? nested(steps, 'event.create', input.newEvent).id : input.eventId;
}

type Met = { contactId: string; companyId: string | null; eventId: string | null };
type EventRow = Row & { name: string; held_on: string };

/** What the meeting says: "Met at <event> on <date>" at the event's date, or a plain note without one. */
function meetingOf(db: DatabaseSync, eventId: string | null) {
  if (!eventId) {
    return { kind: 'note', subject: 'Business card received', occurredAt: null };
  }
  const event = requireRow<EventRow>(db, 'events', eventId, 'Event');
  return {
    kind: 'meeting',
    subject: `Met at ${event.name} on ${dateText(event.held_on)}`,
    occurredAt: event.held_on,
  };
}

/** The "Met at" activity on the contact and its company, with the follow-up task if asked. */
function logMeeting(steps: Steps, input: Input, met: Met, extraNote: string | null): void {
  const name = [input.firstName, input.lastName].filter(Boolean).join(' ') || 'this contact';
  const due = input.followUpOn;
  nested(steps, 'activity.log', {
    ...meetingOf(steps.context.db, met.eventId),
    body: [input.note, extraNote].filter(Boolean).join('\n') || null,
    contactId: met.contactId,
    companyId: met.companyId,
    eventId: met.eventId,
    followUpWhen: due ? 'custom' : null,
    followUpDate: due,
    followUpTitle: due ? (input.followUpTitle ?? `Follow up with ${name}`) : null,
  });
}

/**
 * A scanned card in one transaction: the company if asked, the contact (new, or an existing one
 * that gains what is missing), the "Met at" activity and the follow-up task, each through its own
 * command so every row is audited. A card never merges with a record by itself.
 */
const save = defineCommand({
  schema,
  roles: WRITERS,
  handler: (context) => {
    const { input, db } = context;
    const steps: Steps = { entries: [], context };
    const eventId = eventIdOf(steps, input);
    const companyId = companyIdOf(steps, input);
    let contactId: string;
    let extraNote: string | null = null;
    if (input.contactId) {
      const existing = updateExisting(steps, input);
      contactId = existing.id;
      extraNote = existing.extraNote;
      if (companyId && !isLinked(db, companyId, contactId)) {
        nested(steps, 'companyContact.add', { companyId, contactId, role: 'other' });
      }
    } else {
      contactId = createContact(steps, input, companyId);
    }
    logMeeting(steps, input, { contactId, companyId, eventId }, extraNote);
    const [first, ...rest] = steps.entries;
    const result = { id: contactId, version: 1, contactId, companyId, eventId };
    return { ...first!, result, related: rest };
  },
});

export const cardCommands: CommandRegistry = { 'card.save': save };

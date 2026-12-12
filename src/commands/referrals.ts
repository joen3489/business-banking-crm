import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { configuredToday } from '../dates.ts';
import { addDays } from '../domain/key-dates.ts';
import { REFERRAL_KINDS, vocabField } from '../domain/vocab.ts';
import { customOnCreate, withCustomValues } from './custom-values.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import type { DealRow } from './deal-support.ts';
import {
  MANAGERS,
  WRITERS,
  findRow,
  idField,
  insertRow,
  optionalDate,
  optionalId,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

/** Kinds that are not a person or firm to thank. */
const UNTHANKED_KINDS = ['website', 'campaign', 'event'];
const THANK_YOU_DAYS = 3;

export type ReferralSourceRow = Row & {
  kind: string;
  name: string;
  contact_id: string | null;
  company_id: string | null;
  user_id: string | null;
  owner_id: string | null;
  system_key: string | null;
  active: number;
  notes: string | null;
};

const kindField = vocabField(REFERRAL_KINDS);
const linkFields = { contactId: optionalId, companyId: optionalId, userId: optionalId };

type Links = { contactId: string | null; companyId: string | null; userId: string | null };

/** At most one link, and it must exist; returns the linked record's name. */
function linkedName(db: DatabaseSync, links: Links): string | null {
  const given = [links.contactId, links.companyId, links.userId].filter(Boolean);
  if (given.length > 1) {
    throw new AppError(
      400,
      'Link a referral source to a contact, a company or a user, not several',
    );
  }
  if (links.contactId) {
    return requireRow<{ display_name: string }>(db, 'contacts', links.contactId, 'Contact')
      .display_name;
  }
  if (links.companyId) {
    return requireRow<{ legal_name: string }>(db, 'companies', links.companyId, 'Company')
      .legal_name;
  }
  if (links.userId) {
    return requireRow<{ display_name: string }>(db, 'users', links.userId, 'User').display_name;
  }
  return null;
}

function requireOwner(db: DatabaseSync, ownerId: string | null): void {
  if (ownerId) {
    requireRow(db, 'users', ownerId, 'Owner');
  }
}

const create = defineCommand({
  schema: z.strictObject({
    kind: kindField,
    name: optionalText(200),
    ...linkFields,
    // Left out: the actor owns it. Empty or null: Unassigned.
    ownerId: z.string().nullish(),
    notes: optionalText(2000),
    custom: customOnCreate,
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const name = input.name ?? linkedName(db, input);
    if (!name) {
      throw new AppError(400, 'Enter a name, or link a contact, company or user to take it from');
    }
    const ownerId = input.ownerId === undefined ? actor.id : input.ownerId || null;
    requireOwner(db, ownerId);
    const id = insertRow(db, 'referral_sources', now, {
      kind: input.kind,
      name,
      contact_id: input.contactId,
      company_id: input.companyId,
      user_id: input.userId,
      owner_id: ownerId,
      notes: input.notes,
      created_by: actor.id,
    });
    const created = reload(db, 'referral_sources', 'referral_source', id, null);
    return withCustomValues(db, created, 'referral_source', input.custom, now);
  },
});

const update = defineCommand({
  schema: z.strictObject({
    id: idField,
    kind: kindField,
    name: z.string().trim().min(1).max(200),
    ...linkFields,
    ownerId: optionalId,
    notes: optionalText(2000),
  }),
  roles: WRITERS,
  currentVersion: versionOf('referral_sources'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<ReferralSourceRow>(
      db,
      'referral_sources',
      input.id,
      'Referral source',
    );
    if (before.system_key && input.kind !== before.kind) {
      throw new AppError(409, 'The kind of a built-in source cannot be changed');
    }
    linkedName(db, input);
    const isManager = actor.role === 'admin' || actor.role === 'manager';
    if (!isManager && input.ownerId !== before.owner_id) {
      throw new AppError(403, 'A manager reassigns the owner of a referral source');
    }
    requireOwner(db, input.ownerId);
    updateRow(db, 'referral_sources', input.id, now, {
      kind: input.kind,
      name: input.name,
      contact_id: input.contactId,
      company_id: input.companyId,
      user_id: input.userId,
      owner_id: input.ownerId,
      notes: input.notes,
    });
    return reload(db, 'referral_sources', 'referral_source', input.id, before);
  },
});

function setActive(active: boolean) {
  return defineCommand({
    schema: z.strictObject({ id: idField }),
    roles: WRITERS,
    currentVersion: versionOf('referral_sources'),
    handler: ({ db, input, now }) => {
      const before = requireRow<ReferralSourceRow>(
        db,
        'referral_sources',
        input.id,
        'Referral source',
      );
      if (!active && before.system_key) {
        throw new AppError(409, 'A built-in referral source cannot be deactivated');
      }
      if (Boolean(before.active) === active) {
        throw new AppError(
          409,
          `This referral source is already ${active ? 'active' : 'inactive'}`,
        );
      }
      updateRow(db, 'referral_sources', input.id, now, { active: active ? 1 : 0 });
      return reload(db, 'referral_sources', 'referral_source', input.id, before);
    },
  });
}

function activeSource(db: DatabaseSync, id: string): ReferralSourceRow {
  const source = requireRow<ReferralSourceRow>(db, 'referral_sources', id, 'Referral source');
  if (!source.active) {
    throw new AppError(409, 'That referral source is inactive');
  }
  return source;
}

const setReferral = defineCommand({
  schema: z.strictObject({ id: idField, referralSourceId: idField, referredOn: optionalDate }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal');
    activeSource(db, input.referralSourceId);
    updateRow(db, 'deals', input.id, now, {
      referral_source_id: input.referralSourceId,
      referred_on: input.referredOn ?? configuredToday(),
    });
    const outcome = reload(db, 'deals', 'deal', input.id, before);
    const adopted = adoptFirstReferral(db, now, before.company_id, input.referralSourceId);
    const thanks = openThanksOnReferral(db, input.id, actor.id, now);
    const related = [adopted, thanks].filter((entry): entry is AuditEntry => entry !== null);
    return related.length > 0 ? { ...outcome, related } : outcome;
  },
});

/**
 * Sets the company's first referral source when it has none; returns the company's audit entry,
 * or null when nothing changed. The one place deals, concept intake and imports share.
 */
export function adoptFirstReferral(
  db: DatabaseSync,
  now: string,
  companyId: string,
  sourceId: string | null,
): AuditEntry | null {
  const before = requireRow<Row & { first_referral_source_id: string | null }>(
    db,
    'companies',
    companyId,
    'Company',
  );
  if (!sourceId || before.first_referral_source_id) {
    return null;
  }
  updateRow(db, 'companies', companyId, now, { first_referral_source_id: sourceId });
  return companyAudit(companyId, before, requireRow<Row>(db, 'companies', companyId, 'Company'));
}

function companyAudit(id: string, before: Row, after: Row): AuditEntry {
  return { recordType: 'company', recordId: id, before, after };
}

const setFirstReferral = defineCommand({
  schema: z.strictObject({ id: idField, referralSourceId: optionalId }),
  roles: MANAGERS,
  currentVersion: versionOf('companies'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'companies', input.id, 'Company');
    if (input.referralSourceId) {
      requireRow(db, 'referral_sources', input.referralSourceId, 'Referral source');
    }
    updateRow(db, 'companies', input.id, now, { first_referral_source_id: input.referralSourceId });
    return reload(db, 'companies', 'company', input.id, before);
  },
});

type ThanksDeal = DealRow & { closed_on: string | null; referral_source_id: string | null };

function thankableSource(db: DatabaseSync, deal: ThanksDeal): ReferralSourceRow | null {
  const source = deal.referral_source_id
    ? findRow<ReferralSourceRow>(db, 'referral_sources', deal.referral_source_id)
    : undefined;
  return source && !UNTHANKED_KINDS.includes(source.kind) ? source : null;
}

const thanksTitle = (source: string, company: string) => `Thank ${source} for referring ${company}`;

type Thanks = { deal: ThanksDeal; source: ReferralSourceRow; dueOn: string };

/** Inserts the one thank-you task a deal can have; null when it already exists. */
function insertThanks(db: DatabaseSync, thanks: Thanks, actorId: string, now: string) {
  const { deal, source, dueOn } = thanks;
  const company = requireRow<{ legal_name: string } & Row>(
    db,
    'companies',
    deal.company_id,
    'Company',
  );
  const id = randomUUID();
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO tasks
         (id, title, type, owner_id, due_on, company_id, deal_id, referral_source_id, system_key,
          created_by, version, created_at, updated_at)
       VALUES (?, ?, 'referral_thanks', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      id,
      thanksTitle(source.name, company.legal_name),
      deal.owner_id ?? actorId.replace(/^import:/, ''),
      dueOn,
      deal.company_id,
      deal.id,
      source.id,
      `referral_thanks:${deal.id}`,
      actorId,
      now,
      now,
    );
  if (inserted.changes === 0) {
    return null;
  }
  const task = requireRow<Row>(db, 'tasks', id, 'Task');
  return { recordType: 'task', recordId: id, before: null, after: task };
}

/**
 * Opens the "thank the referrer" task for a deal that was just won with an outside referral source
 * (not website, campaign or event). It opens once per deal: a reopened and re-won deal adds none,
 * and neither does a deal whose task opened when the referral was recorded.
 * Returns the task as an audit entry, or null when none was opened.
 */
export function openReferralThanks(
  db: DatabaseSync,
  dealId: string,
  actorId: string,
  now: string,
): AuditEntry | null {
  const deal = requireRow<ThanksDeal>(db, 'deals', dealId, 'Deal');
  const source = thankableSource(db, deal);
  if (!source || !deal.closed_on) {
    return null;
  }
  const dueOn = addDays(deal.closed_on, THANK_YOU_DAYS);
  return insertThanks(db, { deal, source, dueOn }, actorId, now);
}

/**
 * Opens the same task the day a referral is recorded, due that day. When the deal already has one
 * that is still open and names another source, it is renamed instead of duplicated.
 */
function openThanksOnReferral(
  db: DatabaseSync,
  dealId: string,
  actorId: string,
  now: string,
): AuditEntry | null {
  const deal = requireRow<ThanksDeal & { referred_on: string | null }>(db, 'deals', dealId, 'Deal');
  const source = thankableSource(db, deal);
  if (!source) {
    return null;
  }
  const existing = db
    .prepare('SELECT * FROM tasks WHERE system_key = ?')
    .get(`referral_thanks:${dealId}`) as (Row & { status: string; title: string }) | undefined;
  if (!existing) {
    const dueOn = deal.referred_on ?? configuredToday();
    return insertThanks(db, { deal, source, dueOn }, actorId, now);
  }
  const company = requireRow<{ legal_name: string } & Row>(
    db,
    'companies',
    deal.company_id,
    'Company',
  );
  const title = thanksTitle(source.name, company.legal_name);
  if (existing.status !== 'open' || existing.title === title) {
    return null;
  }
  updateRow(db, 'tasks', existing.id, now, { title, referral_source_id: source.id });
  const after = requireRow<Row>(db, 'tasks', existing.id, 'Task');
  return { recordType: 'task', recordId: existing.id, before: existing, after };
}

/** B4: this module's commands, spread into the registry in index.ts. */
export const referralCommands: CommandRegistry = {
  'referralSource.create': create,
  'referralSource.update': update,
  'referralSource.deactivate': setActive(false),
  'referralSource.activate': setActive(true),
  'deal.setReferral': setReferral,
  'company.setFirstReferral': setFirstReferral,
};

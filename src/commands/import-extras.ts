import type { DatabaseSync } from 'node:sqlite';
import { findRow } from './shared.ts';
import { z } from 'zod';
import { normalizeEmail, normalizePhone } from '../domain/normalize.ts';
import { idField } from './shared.ts';

/** What a re-imported row changes beyond plain fields; each part runs an ordinary command. */
export const extrasSchema = z.strictObject({
  ownerId: idField.optional(),
  stage: z
    .strictObject({
      id: idField,
      kind: z.enum(['open', 'won', 'lost']),
      closedOn: z.string().nullish(),
      lostReason: z.string().optional(),
      lostDetail: z.string().nullish(),
    })
    .optional(),
  dealContacts: z.array(z.strictObject({ contactId: idField, role: z.string() })).optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  companyId: idField.optional(),
  createdAt: z.string().optional(),
});

export type Extras = z.infer<typeof extrasSchema>;

type Data = Record<string, unknown>;
export type ExtrasRun = (
  command: string,
  input: Data,
  version?: number,
) => { id: string; version: number };

function versionNow(db: DatabaseSync, table: string, id: string): number {
  const row = findRow(db, table, id) as {
    version: number;
  };
  return row.version;
}

function applyStage(
  db: DatabaseSync,
  dealId: string,
  stage: NonNullable<Extras['stage']>,
  run: ExtrasRun,
) {
  const version = versionNow(db, 'deals', dealId);
  if (stage.kind === 'won') {
    run('deal.win', { id: dealId, closedOn: stage.closedOn ?? null }, version);
  } else if (stage.kind === 'lost') {
    const lost = { id: dealId, lostReason: stage.lostReason, lostDetail: stage.lostDetail };
    run('deal.lose', { ...lost, closedOn: stage.closedOn ?? null }, version);
  } else {
    run('deal.move', { id: dealId, stageId: stage.id }, version);
  }
}

/** Adds the new value as a contact method and makes it the primary one; the old one stays. */
function applyMethod(
  db: DatabaseSync,
  contactId: string,
  kind: 'email' | 'phone',
  value: string,
  run: ExtrasRun,
) {
  const normalized = kind === 'email' ? normalizeEmail(value) : normalizePhone(value);
  const existing = db
    .prepare(
      'SELECT id, version FROM contact_methods WHERE contact_id = ? AND kind = ? AND value_normalized = ?',
    )
    .get(contactId, kind, normalized) as { id: string; version: number } | undefined;
  const method = existing ?? run('contactMethod.add', { contactId, kind, value });
  const row = db.prepare('SELECT is_primary FROM contact_methods WHERE id = ?').get(method.id) as {
    is_primary: number;
  };
  if (row.is_primary === 0) {
    const version = versionNow(db, 'contact_methods', method.id);
    run('contactMethod.makePrimary', { id: method.id }, version);
  }
}

function applyContactExtras(db: DatabaseSync, id: string, extras: Extras, run: ExtrasRun) {
  if (extras.ownerId) {
    run('contact.setOwner', { id, ownerId: extras.ownerId }, versionNow(db, 'contacts', id));
  }
  if (extras.email) {
    applyMethod(db, id, 'email', extras.email, run);
  }
  if (extras.phone) {
    applyMethod(db, id, 'phone', extras.phone, run);
  }
  if (extras.companyId) {
    run('companyContact.add', { companyId: extras.companyId, contactId: id, role: 'other' });
  }
}

function applyDealExtras(db: DatabaseSync, id: string, extras: Extras, run: ExtrasRun) {
  if (extras.ownerId) {
    run('deal.setOwner', { id, ownerId: extras.ownerId }, versionNow(db, 'deals', id));
  }
  if (extras.stage) {
    applyStage(db, id, extras.stage, run);
  }
  for (const link of extras.dealContacts ?? []) {
    run('dealContact.add', { dealId: id, ...link });
  }
}

/** Runs the extras of one changed row against its record, in a fixed order. */
export function applyExtras(
  db: DatabaseSync,
  kind: string,
  id: string,
  extras: Extras,
  run: ExtrasRun,
): void {
  if (kind === 'deals') {
    applyDealExtras(db, id, extras, run);
  } else if (kind === 'companies' && extras.ownerId) {
    run('company.setOwner', { id, ownerId: extras.ownerId }, versionNow(db, 'companies', id));
  } else if (kind === 'contacts') {
    applyContactExtras(db, id, extras, run);
  }
}

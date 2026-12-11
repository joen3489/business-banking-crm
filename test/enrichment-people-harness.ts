import assert from 'node:assert/strict';
import type { Actor } from '../src/auth/actor.ts';
import { currentEnrichment } from '../src/enrichment/config.ts';
import { lookupCompany } from '../src/enrichment/lookup.ts';
import { AppError } from '../src/errors.ts';
import { companyId, enrichmentSetup } from './enrichment-harness.ts';
import type { Behavior } from './enrichment-harness.ts';
import type { Demo } from './tableau-harness.ts';

export const closers: (() => void)[] = [];

/** The demo with Apollo behind a fake server; the server is shut when the test ends, even on failure. */
export async function setup(behavior?: Behavior, options?: { monthlyCap?: number }) {
  const made = await enrichmentSetup(behavior, options);
  closers.push(made.close);
  return made;
}

export const COBALT = 'Cobalt Ridge Machining';
export const BRINDLE = 'Brindle Creek Bakery';

export function runtime() {
  const current = currentEnrichment();
  assert.ok(current);
  return current;
}

export function people(demo: Demo, actor: Actor, name: string) {
  return lookupCompany(demo.db, runtime(), actor, companyId(demo, name), [], undefined, {
    people: true,
  });
}

export type ContactLine = {
  id: string;
  display_name: string;
  title: string | null;
  found_by: string | null;
  met_at: string | null;
  created_by: string;
  version: number;
  source_record_id: string | null;
  apollo_person_id: string | null;
};

export function found(demo: Demo, company: string): ContactLine[] {
  return demo.db
    .prepare(
      `SELECT c.* FROM contacts c JOIN company_contacts l ON l.contact_id = c.id
       WHERE l.company_id = ? AND c.found_by = 'apollo' ORDER BY c.display_name`,
    )
    .all(companyId(demo, company)) as ContactLine[];
}

export function emailsOf(demo: Demo, contactId: string): string[] {
  const rows = demo.db
    .prepare("SELECT value FROM contact_methods WHERE contact_id = ? AND kind = 'email'")
    .all(contactId) as { value: string }[];
  return rows.map((row) => row.value);
}

export function statusOf(action: () => unknown): number {
  try {
    action();
  } catch (error) {
    return error instanceof AppError ? error.status : -1;
  }
  return 0;
}

export function peopleRow(demo: Demo) {
  return demo.db.prepare('SELECT * FROM enrichment_lookups WHERE people = 1').get() as Record<
    string,
    unknown
  >;
}

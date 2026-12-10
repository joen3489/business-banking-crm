/** Demo import mappings, made through the real command, so the Imports page shows them. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';

type Mapping = { kind: string; sourceValue: string; target: string };

export function seedImportMappings(db: DatabaseSync, admin: Actor, ownerId: string): void {
  const mappings: Mapping[] = [
    { kind: 'lost_reason', sourceValue: 'Went with competitor', target: 'chose_another_lender' },
    { kind: 'lost_reason', sourceValue: 'No longer needed', target: 'withdrew' },
    { kind: 'product', sourceValue: 'Equipment Finance', target: 'equipment' },
    { kind: 'product', sourceValue: 'Commercial Mortgage', target: 'commercial_real_estate' },
    { kind: 'owner', sourceValue: 'hs-owner-1001', target: ownerId },
    { kind: 'contact_role', sourceValue: 'Signing authority', target: 'borrower_signer' },
    { kind: 'contact_role', sourceValue: 'Outside accountant', target: 'outside_cpa' },
  ];
  for (const input of mappings) {
    runCommand(db, admin, { command: 'importMapping.set', idempotencyKey: randomUUID(), input });
  }
}

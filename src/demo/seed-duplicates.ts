/** One duplicate pair from a messy HubSpot export, for the merge walk-through: same company, two spellings. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';

type Ids = { id: string };

export function seedDuplicates(db: DatabaseSync, priya: Actor, tom: Actor, admin: Actor): void {
  const exec = (actor: Actor, command: string, input: Record<string, unknown>) =>
    runCommand(db, actor, { command, idempotencyKey: randomUUID(), input }) as Ids;
  const pipeline = db.prepare("SELECT id FROM pipelines WHERE key = 'commercial'").get() as Ids;
  const person = { firstName: 'Renata', lastName: 'Okafor', confirmDuplicate: true };
  const original = exec(priya, 'company.create', {
    legalName: 'Harborview Marine Supply, LLC',
    city: 'Cleveland',
    state: 'OH',
    industry: 'Wholesale',
    annualRevenueCents: 425_000_000,
    employeeCount: 38,
  });
  exec(priya, 'contact.create', {
    ...person,
    email: 'renata.okafor@harborview.example',
    companyId: original.id,
    role: 'owner',
  });
  exec(priya, 'deal.create', {
    companyId: original.id,
    pipelineId: pipeline.id,
    product: 'line_of_credit',
    requestedAmountCents: 75_000_000,
  });
  const copy = exec(admin, 'company.create', {
    legalName: 'Harborview Marine Supply LLC',
    city: 'Cleveland',
    state: 'OH',
    phone: '216-555-0142',
    website: 'harborviewmarine.example',
    confirmDuplicate: true,
  });
  exec(tom, 'contact.create', {
    ...person,
    email: 'renata.okafor@harborview.example',
    phone: '216-555-0143',
    companyId: copy.id,
    role: 'owner',
  });
  exec(tom, 'activity.log', {
    kind: 'note',
    subject: 'Met at the marine trade show',
    companyId: copy.id,
  });
  exec(tom, 'task.create', { title: 'Send the treasury services overview', companyId: copy.id });
}

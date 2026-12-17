import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { addContact } from './deal-helpers.ts';
import { run } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';
import type { TeamsFixture } from './sight-harness.ts';
import { makeVendor } from './vendor-helpers.ts';

const NOW = '2026-12-09T00:00:00.000Z';
const LONG_AGO = '2020-01-01';

export type TeamKey = 'north' | 'south' | 'east';

/** The ids of every kind of work one team owns, all hanging from the shared company and contact. */
export type TeamWork = {
  deal: string;
  loan: string;
  guarantor: string;
  tickler: string;
  request: string;
  activity: string;
  activityLink: string;
  task: string;
  list: string;
  entry: string;
  sequence: string;
  step: string;
  enrollment: string;
  engagement: string;
  folder: string;
  report: string;
};

export type World = TeamsFixture & {
  contactId: string;
  otherContactId: string;
  vendor: { companyId: string; vendorId: string };
  fieldId: string;
  templateId: string;
  work: Record<TeamKey, TeamWork>;
  /** Names that appear only in East's work and must never reach a North page. */
  canaries: string[];
};

function addEmail(db: DatabaseSync, contactId: string, address: string): void {
  db.prepare(
    `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, is_primary, created_at, updated_at)
     VALUES (?, ?, 'email', ?, ?, 1, ?, ?)`,
  ).run(randomUUID(), contactId, address, address, NOW, NOW);
}

function connectMailbox(db: DatabaseSync, actor: Actor): void {
  db.prepare(
    `INSERT INTO mail_connections (id, user_id, mailbox, entra_oid, status, connected_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
  ).run(randomUUID(), actor.id, `${actor.id}@cu.example`, actor.id, NOW, NOW, NOW);
}

function idOf(db: DatabaseSync, sql: string, ...params: string[]): string {
  return (db.prepare(sql).get(...params) as { id: string }).id;
}

type Team = { label: string; banker: Actor; manager: Actor; dealId: string };

type Made = { id: string };

/** The deal's loan, guarantor, note, task, folder and custom value. */
function dealWork(world: World, team: Team) {
  const { db, companyId, contactId, fieldId } = world;
  const { label, banker, dealId } = team;
  const loan = run(db, banker, 'loan.create', {
    borrowerCompanyId: companyId,
    dealId,
    product: 'term_loan',
    originalAmountCents: 100_000,
    loanNumber: `${label}-LOAN-1`,
    status: 'booked',
  });
  run(db, banker, 'dealContact.add', { dealId, contactId, role: 'guarantor' });
  const guarantor = run(db, banker, 'loanGuarantor.add', {
    loanId: loan.id,
    contactId,
    guarantee: 'unlimited',
  });
  const tickler = run(db, banker, 'loanTickler.add', {
    loanId: loan.id,
    kind: 'annual_financials',
    frequency: 'annual',
    nextDueOn: '2027-03-31',
    note: `${label} tickler note`,
  });
  const note = { kind: 'note', subject: `${label} note`, companyId, dealId };
  const activity = run(db, banker, 'activity.log', note);
  const task = { title: `${label} task`, dealId, companyId, dueOn: LONG_AGO };
  const folder = run(db, banker, 'recordFolder.link', {
    object: 'deal',
    recordId: dealId,
    driveId: `drive-${label}`,
    itemId: `item-${label}`,
    name: `${label} folder`,
    webUrl: `https://example.sharepoint.com/${label}`,
  });
  const values = [{ fieldId, value: `${label} custom` }];
  run(db, banker, 'customValue.setMany', { object: 'deal', recordId: dealId, values });
  run(db, banker, 'dealRequest.add', { dealId, labels: [`${label} request item`] });
  return { loan, guarantor, tickler, activity, folder, task: run(db, banker, 'task.create', task) };
}

/** The prospect list, sequence with an enrollment, vendor order and saved report. */
function listWork(world: World, team: Team) {
  const { db, contactId, vendor, templateId } = world;
  const { label, banker, manager, dealId } = team;
  const list = run(db, banker, 'prospectList.create', { name: `${label} list` });
  const entry = run(db, banker, 'prospectEntry.add', { listId: list.id, contactIds: [contactId] });
  const sequence = run(db, manager, 'sequence.create', { name: `${label} touch`, scope: 'shared' });
  const step = { sequenceId: sequence.id, templateId, delayBusinessDays: 0 };
  run(db, manager, 'sequenceStep.add', step);
  run(db, banker, 'sequence.enroll', { sequenceId: sequence.id, contactIds: [contactId] });
  const engagement = run(db, banker, 'dealVendor.add', {
    dealId,
    vendorId: vendor.vendorId,
    category: 'appraiser',
    orderedOn: '2026-10-01',
    feeCents: 50_000,
  });
  const report = run(db, banker, 'report.save', {
    name: `${label} report`,
    shared: false,
    definition: { schemaVersion: 1, object: 'deals', columns: ['name', 'company'] },
  });
  return { list, entry, sequence, engagement, report };
}

function teamWork(world: World, team: Team): TeamWork {
  const { db } = world;
  const made = dealWork(world, team);
  const more = listWork(world, team);
  const pick = (sql: string, table: Made) => idOf(db, sql, table.id);
  return {
    deal: team.dealId,
    loan: made.loan.id,
    guarantor: made.guarantor.id,
    tickler: made.tickler.id,
    request: idOf(db, 'SELECT id FROM deal_requests WHERE deal_id = ?', team.dealId),
    activity: made.activity.id,
    activityLink: pick(
      'SELECT id FROM activity_links WHERE activity_id = ? LIMIT 1',
      made.activity,
    ),
    task: made.task.id,
    list: more.list.id,
    entry: more.entry.id,
    sequence: more.sequence.id,
    step: pick('SELECT id FROM sequence_steps WHERE sequence_id = ?', more.sequence),
    enrollment: pick('SELECT id FROM sequence_enrollments WHERE sequence_id = ?', more.sequence),
    engagement: more.engagement.id,
    folder: made.folder.id,
    report: more.report.id,
  };
}

/** The shared directory the teams' work hangs from: contacts, a vendor, a field, a template. */
function sharedDirectory(base: TeamsFixture) {
  const { db, actors } = base;
  const admin = { id: 'test-admin', name: 'Test Admin', role: 'admin' } as const;
  for (const person of Object.values(actors)) {
    if (person.role !== 'analyst') {
      connectMailbox(db, person);
    }
  }
  const contactId = addContact(db, 'Shared Person');
  addEmail(db, contactId, 'shared.person@example.test');
  const otherContactId = addContact(db, 'Other Person');
  addEmail(db, otherContactId, 'other.person@example.test');
  const fieldId = run(db, admin, 'customField.create', {
    object: 'deal',
    label: 'Notes tag',
    kind: 'text',
  }).id;
  const templateId = run(db, actors.northManager, 'emailTemplate.create', {
    name: 'Hello',
    subject: 'Hello {{contact.first_name}}',
    body: 'Hi {{contact.first_name}}.',
    scope: 'shared',
  }).id;
  const vendor = makeVendor(db, 'Acme Appraisals');
  return { contactId, otherContactId, vendor, fieldId, templateId };
}

/**
 * Open teams North and South and walled team East, each with one deal and one record of every kind of
 * work on the same company and contact, all made through the real commands.
 */
export function buildWorld(): World {
  const base = buildTeams();
  const { actors, deals } = base;
  const world: World = {
    ...base,
    ...sharedDirectory(base),
    work: {} as World['work'],
    canaries: [
      'East deal',
      'East note',
      'East task',
      'East list',
      'East touch',
      'East folder',
      'East tickler',
      'East request item',
    ],
  };
  const teams: Record<TeamKey, Team> = {
    north: {
      label: 'North',
      banker: actors.northBanker,
      manager: actors.northManager,
      dealId: deals.north,
    },
    south: {
      label: 'South',
      banker: actors.southBanker,
      manager: actors.northManager,
      dealId: deals.south,
    },
    east: {
      label: 'East',
      banker: actors.eastBanker,
      manager: actors.eastManager,
      dealId: deals.east,
    },
  };
  for (const key of ['north', 'south', 'east'] as const) {
    world.work[key] = teamWork(world, teams[key]);
  }
  return world;
}

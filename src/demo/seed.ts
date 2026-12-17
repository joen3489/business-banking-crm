import { allowDemoHosts } from '../microsoft/trusted-urls.ts';
import { seedStageTasks } from './seed-stage-tasks.ts';
import { seedFollowThrough } from './seed-follow-through.ts';
/**
 * Builds the demo database through the real commands, so the audit log, versions and receipts are
 * genuine. Dates come from `today`, so the demo always looks current.
 */
import { demoDealTerms, demoLoanExtras } from './seed-terms.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { configuredToday } from '../dates.ts';
import { DEMO_DEAL_FOLDERS } from './drive-data.ts';
import { demoNaics } from './enrichment.ts';
import { demoDealFolder, demoDriveId } from './drive.ts';
import { LIBRARY_EMAIL, libraryWebUrl } from './library.ts';
import { ensureDemoUsers } from './runtime.ts';
import { seedGoals } from './seed-goals.ts';
import { seedImportMappings } from './seed-import-mappings.ts';
import { seedProspecting } from './seed-prospects.ts';
import { seedSpecialAssets, seedTeams } from './seed-teams.ts';
import { seedDuplicates } from './seed-duplicates.ts';
import { seedExposure } from './seed-exposure.ts';
import { seedDealHistory } from './seed-history.ts';
import { seedProductDeals, seedRelationshipDeals } from './seed-products.ts';
import { seedCoverageAndReviews } from './seed-reviews.ts';
import { seedEvents } from './seed-events.ts';
import { demoLoss, seedCompetitors, seedCompliance } from './seed-compliance.ts';
import { seedSequences } from './seed-sequences.ts';
import { seedTableau } from './seed-tableau.ts';
import { seedTemplates } from './seed-templates.ts';
import { seedVendors } from './seed-vendors.ts';
import { SEED_COMPANIES, SEED_REFERRAL_SOURCES, demoContactEmail } from './seed-data.ts';
import type { DemoUserKey } from './seed-data.ts';
import {
  SEED_ACTIVITIES,
  SEED_DEALS,
  SEED_LOANS,
  demoLoanBalanceCents,
  SEED_REPORTS,
  SEED_TASKS,
} from './seed-data-work.ts';

type Ids = { id: string };

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export type DemoSeed = {
  companies: string[];
  contacts: string[][];
  deals: string[];
  referrals: string[];
  loans: string[];
};

type Seeder = {
  db: DatabaseSync;
  today: string;
  people: Map<DemoUserKey, Actor>;
};

/** Runs one command; a command on an existing row names the version it was just given (1). */
function exec(seeder: Seeder, actor: Actor, command: string, input: Record<string, unknown>) {
  const changesRow = /\.(move|win|lose|complete|updateBalance)$/.test(command);
  return runCommand(seeder.db, actor, {
    command,
    idempotencyKey: randomUUID(),
    input,
    expectedVersion: changesRow ? 1 : undefined,
  }) as Ids;
}

function person(seeder: Seeder, key: DemoUserKey): Actor {
  const found = seeder.people.get(key);
  if (!found) {
    throw new Error(`No demo user ${key}`);
  }
  return found;
}

function cents(thousands: number): number {
  return thousands * 100_000;
}

function seedDirectory(seeder: Seeder, seed: DemoSeed): void {
  SEED_COMPANIES.forEach((entry, index) => {
    const actor = person(seeder, entry.owner);
    const created = exec(seeder, actor, 'company.create', {
      legalName: entry.name,
      industry: entry.industry,
      naicsCode: demoNaics(entry.industry),
      entityType: entry.entity,
      city: entry.city,
      state: entry.state,
      annualRevenueCents: entry.revenueDollars * 100,
      employeeCount: entry.employees,
    });
    seed.companies.push(created.id);
    seed.contacts.push(
      entry.contacts.map(
        (contact, position) =>
          exec(seeder, actor, 'contact.create', {
            firstName: contact[0],
            lastName: contact[1],
            title: contact[2],
            email: demoContactEmail(index, position === 0 ? 0 : 1),
            phone: `555-01${String(index).padStart(2, '0')}-${position}000`,
            companyId: created.id,
            role: contact[3],
          }).id,
      ),
    );
  });
  SEED_REFERRAL_SOURCES.forEach((entry) => {
    const created = exec(seeder, person(seeder, entry.owner), 'referralSource.create', {
      kind: entry.kind,
      name: entry.name,
    });
    seed.referrals.push(created.id);
  });
}

function seedMemberships(seeder: Seeder, seed: DemoSeed): void {
  const manager = person(seeder, 'marcus');
  seed.companies.slice(0, 14).forEach((companyId, index) => {
    exec(seeder, manager, 'membership.open', {
      companyId,
      memberNumber: `M-${1001 + index}`,
      openedOn: addDays(seeder.today, -(400 + index * 130)),
    });
  });
}

/** Two linked companies, so the Related companies panel has something to show. */
function seedRelations(seeder: Seeder, seed: DemoSeed): void {
  const [cobalt, amberlight] = [seed.companies[1], seed.companies[10]];
  exec(seeder, person(seeder, 'priya'), 'companyRelation.add', {
    companyId: amberlight,
    otherCompanyId: cobalt,
    kind: 'affiliate',
    note: 'Amberlight owns the building the Toledo plant leases',
  });
}

function pipelineIds(db: DatabaseSync, key: string) {
  const pipeline = db.prepare('SELECT id FROM pipelines WHERE key = ?').get(key) as Ids;
  const stages = db
    .prepare('SELECT id, key FROM pipeline_stages WHERE pipeline_id = ?')
    .all(pipeline.id) as { id: string; key: string }[];
  return { id: pipeline.id, stages: new Map(stages.map((stage) => [stage.key, stage.id])) };
}

function seedDeals(seeder: Seeder, seed: DemoSeed): void {
  const { today, db } = seeder;
  const pipelines = { commercial: pipelineIds(db, 'commercial'), sba: pipelineIds(db, 'sba') };
  for (const [index, entry] of SEED_DEALS.entries()) {
    const actor = person(seeder, entry.owner);
    const open = entry.stage !== 'won' && entry.stage !== 'lost';
    const pipeline = pipelines[entry.pipeline];
    const referral = entry.referral === null ? null : (seed.referrals[entry.referral] ?? null);
    const created = exec(seeder, actor, 'deal.create', {
      companyId: seed.companies[entry.company],
      pipelineId: pipeline.id,
      product: entry.product,
      requestedAmountCents: cents(entry.thousands),
      expectedCloseOn: addDays(today, entry.closeInDays),
      primaryContactId: seed.contacts[entry.company]?.[0],
      referralSourceId: referral,
      referredOn: referral ? addDays(today, entry.closeInDays - 60) : null,
      ...(open ? demoDealTerms(index, entry.product, today) : {}),
    });
    seed.deals.push(created.id);
    advanceDeal(seeder, actor, created.id, entry, pipeline.stages);
  }
}

function advanceDeal(
  seeder: Seeder,
  actor: Actor,
  id: string,
  entry: (typeof SEED_DEALS)[number],
  stages: Map<string, string>,
): void {
  const closedOn = addDays(seeder.today, entry.closeInDays);
  if (entry.stage === 'won') {
    exec(seeder, actor, 'deal.win', { id, closedOn });
  } else if (entry.stage === 'lost') {
    exec(seeder, actor, 'deal.lose', { id, ...demoLoss(entry.lostReason), closedOn });
  } else if (entry.stage !== 'lead' && stages.has(entry.stage)) {
    exec(seeder, actor, 'deal.move', { id, stageId: stages.get(entry.stage) });
  }
}

/** Links the deals that have a demo OneDrive folder to it, as the folder's owner. */
function seedFolders(seeder: Seeder, seed: DemoSeed): void {
  for (const entry of DEMO_DEAL_FOLDERS.slice(0, 1)) {
    const folder = demoDealFolder(entry.deal);
    exec(seeder, person(seeder, entry.owner), 'recordFolder.link', {
      object: 'deal',
      recordId: seed.deals[entry.deal],
      driveId: folder.driveId,
      itemId: folder.itemId,
      name: folder.name,
      webUrl: folder.webUrl,
    });
  }
}

/** Points the shared library at the demo's SharePoint library, as the admin would. */
function seedLibrarySettings(seeder: Seeder): void {
  exec(seeder, person(seeder, 'dana'), 'library.configure', {
    siteId: 'demo-site-business-banking',
    driveId: demoDriveId(LIBRARY_EMAIL),
    itemId: 'root',
    name: 'Business Banking Team Library',
    webUrl: libraryWebUrl('root'),
  });
}

function seedLoans(seeder: Seeder, seed: DemoSeed): void {
  const { today } = seeder;
  let number = 1001;
  const finish = (actor: Actor, loanId: string, thousands: number) => {
    seed.loans.push(loanId);
    const balance = demoLoanBalanceCents(thousands);
    exec(seeder, actor, 'loan.updateBalance', {
      id: loanId,
      currentBalanceCents: balance,
      balanceAsOf: addDays(today, -7),
    });
  };
  for (const entry of SEED_LOANS) {
    const actor = person(seeder, entry.officer);
    const created = exec(seeder, actor, 'loan.create', {
      borrowerCompanyId: seed.companies[entry.company],
      product: entry.product,
      originalAmountCents: cents(entry.thousands),
      status: 'booked',
      loanNumber: `DL-${number++}`,
      rateBasisPoints: entry.rateBps,
      rateType: 'fixed',
      originatedOn: addDays(today, -entry.originatedDaysAgo),
      maturityOn: addDays(today, entry.maturesInDays),
      paymentFrequency: 'monthly',
      nextReviewOn: addDays(today, entry.reviewInDays),
      ...demoLoanExtras(entry.product, entry.company),
    });
    finish(actor, created.id, entry.thousands);
  }
  bookWonDeals(seeder, seed, () => `DL-${number++}`, finish);
  seedUnlinkedLoans(seeder, () => `DL-${number++}`);
}

/** Two loans imported before their borrower company was in the CRM; a banker links them. */
function seedUnlinkedLoans(seeder: Seeder, nextNumber: () => string): void {
  const { today } = seeder;
  const actor = person(seeder, 'priya');
  for (const [product, thousands] of [
    ['term_loan', 420],
    ['line_of_credit', 750],
  ] as const) {
    exec(seeder, actor, 'loan.create', {
      borrowerCompanyId: null,
      product,
      originalAmountCents: cents(thousands),
      status: 'booked',
      loanNumber: nextNumber(),
      rateBasisPoints: 710,
      rateType: 'fixed',
      originatedOn: addDays(today, -200),
      maturityOn: addDays(today, 500),
    });
  }
}

function bookWonDeals(
  seeder: Seeder,
  seed: DemoSeed,
  nextNumber: () => string,
  finish: (actor: Actor, loanId: string, thousands: number) => void,
): void {
  SEED_DEALS.forEach((entry, index) => {
    if (entry.stage !== 'won') {
      return;
    }
    const actor = person(seeder, entry.owner);
    const originated = addDays(seeder.today, entry.closeInDays);
    const booked = exec(seeder, actor, 'loan.bookFromDeal', {
      dealId: seed.deals[index],
      status: 'booked',
      loanNumber: nextNumber(),
      rateBasisPoints: 700,
      rateType: 'fixed',
      originatedOn: originated,
      maturityOn: addDays(originated, 5 * 365),
      paymentFrequency: 'monthly',
      nextReviewOn: addDays(seeder.today, 90),
      ...demoLoanExtras(entry.product, -1),
    });
    finish(actor, booked.id, entry.thousands);
  });
}

function seedWork(seeder: Seeder, seed: DemoSeed): void {
  const { today } = seeder;
  for (const entry of SEED_TASKS) {
    const actor = person(seeder, entry.owner);
    const created = exec(seeder, actor, 'task.create', {
      title: entry.title,
      type: entry.type,
      ownerId: actor.id,
      dueOn: addDays(today, entry.dueInDays),
      companyId: seed.companies[entry.company],
      dealId: entry.deal === null ? null : seed.deals[entry.deal],
    });
    if (entry.done) {
      exec(seeder, actor, 'task.complete', { id: created.id });
    }
  }
  for (const entry of SEED_ACTIVITIES) {
    const actor = person(seeder, entry.owner);
    exec(seeder, actor, 'activity.log', {
      kind: entry.kind,
      occurredAt: `${addDays(today, -entry.daysAgo)}T15:00`,
      subject: entry.subject,
      body: entry.body,
      companyId: seed.companies[entry.company],
      contactId: seed.contacts[entry.company]?.[entry.contact],
      dealId: entry.deal === null ? null : seed.deals[entry.deal],
      ...(entry.kind === 'call'
        ? { direction: 'outbound', callOutcome: 'connected', durationMinutes: 12 }
        : {}),
    });
  }
  for (const report of SEED_REPORTS) {
    exec(seeder, person(seeder, report.owner), 'report.save', {
      name: report.name,
      shared: true,
      definition: report.definition,
    });
  }
}

/** Folders and the library point at the demo's own SharePoint host, allowed while they are written. */
function seedMicrosoftLinks(seeder: Seeder, seed: DemoSeed): void {
  const before = allowDemoHosts(true);
  try {
    seedFolders(seeder, seed);
    seedLibrarySettings(seeder);
  } finally {
    allowDemoHosts(before);
  }
}

/** Fills an empty, migrated database with the demo's fictional data. */
export function seedDemo(db: DatabaseSync, today: string = configuredToday()): DemoSeed {
  const seeder: Seeder = { db, today, people: ensureDemoUsers(db) };
  const seed: DemoSeed = { companies: [], contacts: [], deals: [], referrals: [], loans: [] };
  seedTeams(db, seeder.people);
  seedDirectory(seeder, seed);
  seedMemberships(seeder, seed);
  seedRelations(seeder, seed);
  seedCompetitors(db, person(seeder, 'dana'));
  seedDeals(seeder, seed);
  seedProductDeals(db, seeder.people, today, seed);
  seedRelationshipDeals(db, seeder.people, seed);
  seedMicrosoftLinks(seeder, seed);
  seedLoans(seeder, seed);
  seedWork(seeder, seed);
  seedExposure(db, person(seeder, 'priya'), person(seeder, 'dana'), seed);
  seedProspecting(db, person(seeder, 'priya'), today, seed.companies.slice(14, 19));
  seedTemplates(db, person(seeder, 'marcus'), person(seeder, 'priya'));
  seedImportMappings(db, person(seeder, 'dana'), person(seeder, 'priya').id);
  const bankers = { priya: person(seeder, 'priya'), tom: person(seeder, 'tom') };
  seedVendors(db, person(seeder, 'marcus'), bankers, today, seed.deals);
  const brokers = [11, 14, 17].map((index) => seed.contacts[index]![0]!);
  seedSequences(db, person(seeder, 'marcus'), person(seeder, 'priya'), brokers);
  seedSpecialAssets(db, seeder.people, today, seed);
  seedEvents(db, seeder.people, today, seed);
  seedGoals(db, person(seeder, 'dana'), seeder.people, today);
  seedTableau(db, person(seeder, 'dana'), [person(seeder, 'priya'), person(seeder, 'tom')]);
  seedCoverageAndReviews(db, seeder.people, seed, today);
  seedDuplicates(db, person(seeder, 'priya'), person(seeder, 'tom'), person(seeder, 'dana'));
  seedCompliance(
    db,
    { banker: person(seeder, 'priya'), manager: person(seeder, 'marcus') },
    today,
    seed,
  );
  seedDealHistory(db, today);
  seedStageTasks(db, person(seeder, 'marcus'));
  seedFollowThrough(db, seeder.people, seed, today);
  return seed;
}

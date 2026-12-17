/**
 * Annual relationship reviews and a dashboard in the demo. Four of Priya's companies have a next
 * relationship review (one due in 20 days, one overdue, two later), so her Today and Key dates show
 * them; Tom has saved a review of Saltmarsh Seafood Co with a follow-up task. Marcus has saved
 * "Open SBA deals by stage" and "Won this quarter by product" and put them, with the shared "Open
 * deals by expected close", on the dashboard "SBA desk", shared with Business Banking.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { addMonths } from '../dates.ts';
import { addDays } from '../domain/key-dates.ts';
import { seedCoverage } from './seed-coverage.ts';
import type { DemoUserKey } from './seed-data.ts';

type Seeded = { companies: string[]; contacts: string[][]; deals: string[] };

function exec(db: DatabaseSync, actor: Actor, command: string, input: object, version?: number) {
  const request = { command, idempotencyKey: randomUUID(), input, expectedVersion: version };
  return runCommand(db, actor, request) as { id: string; version: number };
}

const versionOf = (db: DatabaseSync, id: string) =>
  (db.prepare('SELECT version FROM companies WHERE id = ?').get(id) as { version: number }).version;

/** Company index, days from today to its next relationship review. */
const REVIEW_DATES: readonly [number, number][] = [
  [0, 20],
  [1, -6],
  [2, 75],
  [4, 150],
];

function seedReviewDates(db: DatabaseSync, priya: Actor, seed: Seeded, today: string): void {
  for (const [index, days] of REVIEW_DATES) {
    const id = seed.companies[index] as string;
    exec(
      db,
      priya,
      'company.setNextReview',
      { id, nextReviewOn: addDays(today, days) },
      versionOf(db, id),
    );
  }
}

function seedSavedReview(db: DatabaseSync, tom: Actor, seed: Seeded, today: string): void {
  exec(db, tom, 'company.reviewSave', {
    companyId: seed.companies[7],
    notes:
      'Reviewed ownership, the line of credit and deposits with the owner. Payroll is the next conversation.',
    nextReviewOn: addMonths(today, 12),
    tasks: [{ title: 'Send the payroll services proposal', dueOn: addDays(today, 14) }],
  });
}

const SBA_REPORTS = [
  {
    name: 'Open SBA deals by stage',
    definition: {
      schemaVersion: 1,
      object: 'deals',
      columns: ['stage', 'amount'],
      filters: [
        { field: 'status', op: 'eq', value: 'open' },
        { field: 'pipeline', op: 'eq', value: 'SBA lending' },
      ],
      groupBy: 'stage',
      limit: 1000,
    },
  },
  {
    name: 'Won this quarter by product',
    definition: {
      schemaVersion: 1,
      object: 'deals',
      columns: ['product', 'closed_amount'],
      filters: [
        { field: 'status', op: 'eq', value: 'won' },
        { field: 'closed_on', op: 'relative', value: 'this_quarter' },
      ],
      groupBy: 'product',
      limit: 1000,
    },
  },
];

function seedDashboard(db: DatabaseSync, marcus: Actor): void {
  const reports = SBA_REPORTS.map(
    (report) => exec(db, marcus, 'report.save', { ...report, shared: true }).id,
  );
  const unit = db.prepare("SELECT id FROM units WHERE name = 'Business Banking'").get() as
    { id: string } | undefined;
  const dashboard = exec(db, marcus, 'dashboard.create', {
    name: 'SBA desk',
    sharedUnitId: unit?.id ?? null,
  });
  const open = db
    .prepare("SELECT id FROM saved_reports WHERE name = 'Open deals by expected close'")
    .get() as { id: string } | undefined;
  const tiles = [
    ...(open ? [{ savedReportId: open.id, display: 'number' }] : []),
    ...reports.map((savedReportId) => ({ savedReportId, display: 'bars' })),
  ];
  for (const tile of tiles) {
    exec(db, marcus, 'dashboard.addTile', { dashboardId: dashboard.id, ...tile });
  }
}

/** Relationship coverage (teams and tiers), then the review dates, a saved review and a dashboard. */
export function seedCoverageAndReviews(
  db: DatabaseSync,
  people: Map<DemoUserKey, Actor>,
  seed: Seeded,
  today: string,
): void {
  seedCoverage(db, people, seed);
  seedReviewDates(db, people.get('priya') as Actor, seed, today);
  seedSavedReview(db, people.get('tom') as Actor, seed, today);
  seedDashboard(db, people.get('marcus') as Actor);
}

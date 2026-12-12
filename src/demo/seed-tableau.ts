import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { DEMO_VIEWS } from './tableau-data.ts';

type Kept = [source: string, label: string, kind: string];

/** The kept column the meeting prep sheet counts as deposits with us. */
const DEPOSITS_SOURCE = 'Total Deposits';

function viewNamed(name: string) {
  const view = DEMO_VIEWS.find((item) => item.name === name);
  if (!view) {
    throw new Error(`No demo view ${name}`);
  }
  return view;
}

function createFeed(db: DatabaseSync, admin: Actor, input: Record<string, unknown>, kept: Kept[]) {
  const view = viewNamed(String(input.viewName));
  runCommand(db, admin, {
    command: 'tableauFeed.create',
    idempotencyKey: randomUUID(),
    input: {
      name: input.viewName,
      viewId: view.id,
      workbookName: view.workbook,
      viewPath: view.path,
      linkColumn: null,
      linkKind: null,
      filters: [],
      syncDaily: false,
      syncTime: '06:15',
      skipNonWorking: false,
      isPrimary: false,
      columns: kept.map(([source, label, kind]) => ({
        source,
        label,
        kind,
        showCompany: true,
        showReports: true,
        isDeposits: source === DEPOSITS_SOURCE && input.keyKind === 'member_number',
      })),
      ...input,
    },
  });
}

/** The loan report names managers as "Priya Nair" and "Tom Reyes"; map each to its demo user, so none shows as unknown. */
function mapDemoManagers(db: DatabaseSync, admin: Actor, bankers: Actor[]): void {
  for (const banker of bankers) {
    runCommand(db, admin, {
      command: 'tableauRm.map',
      idempotencyKey: randomUUID(),
      input: { value: banker.name, userId: banker.id },
    });
  }
}

/**
 * The demo's two Tableau feeds, ready for Sync now. They are manual, so the demo never changes by
 * itself. The balance history, deposit account numbers and tax IDs in the fake reports are not kept.
 */
export function seedTableau(db: DatabaseSync, admin: Actor, bankers: Actor[]): void {
  mapDemoManagers(db, admin, bankers);
  createFeed(
    db,
    admin,
    {
      viewName: 'Commercial book of business',
      keyColumn: 'Member Number',
      keyKind: 'member_number',
      rmColumn: 'RM Email',
      role: 'rm_source',
    },
    [
      ['Relationship Tier', 'Relationship tier', 'text'],
      ['Total Deposits', 'Total deposits', 'money'],
      ['Total Loans', 'Total loans', 'money'],
      ['Deposit Accounts', 'Deposit accounts', 'number'],
      ['Last Review Date', 'Last review', 'date'],
      ['Branch', 'Branch', 'text'],
    ],
  );
  createFeed(
    db,
    admin,
    {
      viewName: 'Loan portfolio',
      keyColumn: 'Loan Number',
      keyKind: 'loan_number',
      rmColumn: 'RM Name',
      role: 'info',
    },
    [
      ['Outstanding Balance', 'Outstanding balance', 'money'],
      ['Risk Rating', 'Risk rating', 'number'],
      ['Maturity Date', 'Maturity', 'date'],
    ],
  );
}

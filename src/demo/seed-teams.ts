/**
 * Demo teams: the tree, the people in it, and the walled Special Assets team's work, all built
 * through the real commands. Teams are placed before any work exists, so each row is stamped with
 * its owner's team the way production rows are.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { ROOT_UNIT_ID } from '../auth/sight.ts';
import { runCommand } from '../commands/index.ts';
import { DEMO_TEAMS, DEMO_TEAM_LINK, SPECIAL_DEALS, SPECIAL_LOAN } from './seed-data.ts';
import type { DemoTeamKey, DemoUserKey } from './seed-data.ts';

type Ids = { id: string };
export type DemoPeople = Map<DemoUserKey, Actor>;
type Directory = { companies: string[]; contacts: string[][] };

function exec(
  db: DatabaseSync,
  actor: Actor,
  command: string,
  input: Record<string, unknown>,
  expectedVersion?: number,
): Ids {
  const key = randomUUID();
  return runCommand(db, actor, { command, idempotencyKey: key, input, expectedVersion }) as Ids;
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function versionOfUser(db: DatabaseSync, id: string): number {
  const row = db.prepare('SELECT version FROM users WHERE id = ?').get(id) as { version: number };
  return row.version;
}

/** Creates the teams, walls Special Assets, puts people in them and adds the share link. */
export function seedTeams(db: DatabaseSync, people: DemoPeople): Map<DemoTeamKey, string> {
  const admin = people.get('dana') as Actor;
  const units = new Map<DemoTeamKey, string>();
  for (const team of DEMO_TEAMS) {
    const parentId = team.parent === null ? ROOT_UNIT_ID : (units.get(team.parent) as string);
    const created = exec(db, admin, 'unit.create', { name: team.name, parentId });
    units.set(team.key, created.id);
    if (team.walled) {
      exec(db, admin, 'unit.setSegregated', { id: created.id, segregated: true }, 1);
    }
    for (const key of team.members) {
      const member = people.get(key) as Actor;
      const input = { id: member.id, unitId: created.id, moveBook: false };
      exec(db, admin, 'user.setUnit', input, versionOfUser(db, member.id));
    }
  }
  exec(db, admin, 'unitLink.set', {
    unitAId: units.get(DEMO_TEAM_LINK.a),
    unitBId: units.get(DEMO_TEAM_LINK.b),
    effect: DEMO_TEAM_LINK.effect,
  });
  return units;
}

function seedSpecialDeals(db: DatabaseSync, people: DemoPeople, today: string, shared: Directory) {
  const pipeline = db.prepare("SELECT id FROM pipelines WHERE key = 'commercial'").get() as Ids;
  const stages = db
    .prepare('SELECT id, key FROM pipeline_stages WHERE pipeline_id = ?')
    .all(pipeline.id) as { id: string; key: string }[];
  for (const entry of SPECIAL_DEALS) {
    const actor = people.get(entry.owner) as Actor;
    const companyId = shared.companies[entry.company];
    const deal = exec(db, actor, 'deal.create', {
      companyId,
      pipelineId: pipeline.id,
      product: entry.product,
      requestedAmountCents: entry.thousands * 100_000,
      expectedCloseOn: addDays(today, entry.closeInDays),
      primaryContactId: shared.contacts[entry.company]?.[0],
    });
    const stageId = stages.find((stage) => stage.key === entry.stage)?.id;
    exec(db, actor, 'deal.move', { id: deal.id, stageId }, 1);
    exec(db, actor, 'activity.log', {
      kind: 'note',
      occurredAt: `${addDays(today, -3)}T15:00`,
      subject: 'Special Assets review',
      body: entry.note,
      companyId,
      dealId: deal.id,
    });
    exec(db, actor, 'task.create', {
      title: entry.taskTitle,
      type: 'follow_up',
      ownerId: actor.id,
      dueOn: addDays(today, 5),
      companyId,
      dealId: deal.id,
    });
  }
}

function seedSpecialLoanAndList(db: DatabaseSync, renee: Actor, today: string, shared: Directory) {
  const loan = exec(db, renee, 'loan.create', {
    borrowerCompanyId: shared.companies[SPECIAL_LOAN.company],
    product: 'term_loan',
    originalAmountCents: SPECIAL_LOAN.thousands * 100_000,
    status: 'booked',
    loanNumber: SPECIAL_LOAN.loanNumber,
    rateBasisPoints: SPECIAL_LOAN.rateBps,
    rateType: 'fixed',
    originatedOn: addDays(today, -700),
    maturityOn: addDays(today, 60),
    paymentFrequency: 'monthly',
    nextReviewOn: addDays(today, 14),
  });
  exec(
    db,
    renee,
    'loan.updateBalance',
    {
      id: loan.id,
      currentBalanceCents: SPECIAL_LOAN.thousands * 85_000,
      balanceAsOf: addDays(today, -7),
    },
    1,
  );
  const list = exec(db, renee, 'prospectList.create', {
    name: 'Workout watch list',
    description: 'Borrowers Special Assets is following.',
  });
  exec(db, renee, 'prospectEntry.add', {
    listId: list.id,
    companyIds: SPECIAL_DEALS.map((entry) => shared.companies[entry.company]),
  });
}

/** Special Assets' deals, loan, notes, tasks and prospect list on companies Business Banking also works. */
export function seedSpecialAssets(
  db: DatabaseSync,
  people: DemoPeople,
  today: string,
  shared: Directory,
): void {
  seedSpecialDeals(db, people, today, shared);
  seedSpecialLoanAndList(db, people.get('renee') as Actor, today, shared);
}

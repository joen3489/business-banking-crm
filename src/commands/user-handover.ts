import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { requireManages } from '../auth/scope.ts';
import { loadSight, unitVisible } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { reassignDeal } from './deal-owner.ts';
import type { DealRow } from './deal-support.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { HANDOVER_TYPES, handoverItems, keptForTableau } from './handover-items.ts';
import type { HandoverType } from './handover-items.ts';
import { MANAGERS, idField, reload, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';
import { disableUser } from './users.ts';

type UserRow = Row & { unit_id: string; status: string; role: string };

/** The person must exist and sit in a team the actor sees; anyone else is "not found". */
function requireSeen(db: DatabaseSync, sight: Sight, id: string): UserRow {
  const user = requireRow<UserRow>(db, 'users', id, 'User');
  if (!unitVisible(sight, user.unit_id)) {
    throw new AppError(404, 'User not found');
  }
  return user;
}

/** `unit`: the team follows the new owner; `loan`: it follows the loan's deal, else the new officer. */
type Moved = { table: string; type: string; column: string; unit: boolean | 'loan' };

/** The plain reassignments: table, audit type, the owner column, and whether the team follows. */
const SIMPLE: Partial<Record<HandoverType, Moved>> = {
  loans: { table: 'loans', type: 'loan', column: 'officer_id', unit: 'loan' },
  companies: { table: 'companies', type: 'company', column: 'owner_id', unit: false },
  referralSources: {
    table: 'referral_sources',
    type: 'referral_source',
    column: 'owner_id',
    unit: false,
  },
  prospectLists: {
    table: 'prospect_lists',
    type: 'prospect_list',
    column: 'owner_user_id',
    unit: true,
  },
  sequences: { table: 'sequences', type: 'sequence', column: 'owner_user_id', unit: true },
  teamRoles: { table: 'company_team', type: 'company_team', column: 'user_id', unit: false },
  enrollments: {
    table: 'sequence_enrollments',
    type: 'sequence_enrollment',
    column: 'enrolled_by',
    unit: true,
  },
};

/**
 * A loan follows its deal's (already moved) team; when the deal stays in a team the new officer
 * cannot see, or there is no deal, it follows the new officer, so they can open it.
 */
function loanUnit(
  db: DatabaseSync,
  loan: Row & { deal_id?: string | null },
  receiver: UserRow,
): string {
  const deal = loan.deal_id
    ? (db.prepare('SELECT unit_id FROM deals WHERE id = ?').get(loan.deal_id) as
        { unit_id: string } | undefined)
    : undefined;
  const seen = loadSight(db, { id: receiver.id, name: '', role: receiver.role as Actor['role'] });
  return deal && unitVisible(seen, deal.unit_id) ? deal.unit_id : receiver.unit_id;
}

function reassignRows(
  db: DatabaseSync,
  how: Moved,
  ids: string[],
  receiver: UserRow,
  now: string,
): AuditEntry[] {
  return ids.map((id) => {
    const before = requireRow<Row>(db, how.table, id, how.type);
    const values: Record<string, string> = { [how.column]: receiver.id };
    // A personal row follows its owner's team; a task or enrollment on a deal keeps the deal's.
    if (how.unit === 'loan') {
      values.unit_id = loanUnit(db, before, receiver);
    } else if (
      how.unit &&
      !(how.table === 'sequence_enrollments' && 'deal_id' in before && before.deal_id)
    ) {
      values.unit_id = receiver.unit_id;
    }
    updateRow(db, how.table, id, now, values);
    const { recordId, after } = reload(db, how.table, how.type, id, before);
    return { recordType: how.type, recordId, before, after };
  });
}

function moveTasks(db: DatabaseSync, sight: Sight, from: UserRow, to: UserRow, now: string) {
  const items = handoverItems(db, sight, from.id, to.id, ['tasks']).tasks;
  return items.map(({ id }) => {
    const before = requireRow<Row & { deal_id: string | null; loan_id: string | null }>(
      db,
      'tasks',
      id,
      'Task',
    );
    const standalone = !before.deal_id && !before.loan_id;
    const values: Record<string, string> = { owner_id: to.id };
    if (standalone) {
      values.unit_id = to.unit_id;
    }
    updateRow(db, 'tasks', id, now, values);
    const { recordId, after } = reload(db, 'tasks', 'task', id, before);
    return { recordType: 'task', recordId, before, after } as AuditEntry;
  });
}

function moveDeals(
  db: DatabaseSync,
  sight: Sight,
  ids: string[],
  to: UserRow,
  actorId: string,
  now: string,
): AuditEntry[] {
  return ids.flatMap((id) => {
    const before = requireRow<DealRow>(db, 'deals', id, 'Deal');
    const done = reassignDeal(db, sight, before, { dealId: id, ownerId: to.id, actorId, now });
    const { related, ...deal } = done;
    return [{ ...deal } as AuditEntry, ...related];
  });
}

function requirePair(
  db: DatabaseSync,
  actor: Actor,
  sight: Sight,
  input: { fromId: string; toId: string; deactivate: boolean },
) {
  if (input.deactivate && input.fromId === actor.id) {
    throw new AppError(409, 'You cannot disable your own account');
  }
  if (input.fromId === input.toId) {
    throw new AppError(400, 'Choose someone other than the person leaving');
  }
  if (input.deactivate && actor.role !== 'admin') {
    throw new AppError(403, 'Only an admin can deactivate a user');
  }
  const from = requireSeen(db, sight, input.fromId);
  requireManages(sight, from.unit_id);
  const to = requireSeen(db, sight, input.toId);
  if (to.status !== 'active' || to.role === 'analyst') {
    throw new AppError(400, 'Choose an active banker, manager or admin to receive the work');
  }
  return { from, to };
}

const schema = z.strictObject({
  fromId: idField,
  toId: idField,
  include: z.array(z.enum(HANDOVER_TYPES)).min(1),
  deactivate: z.boolean().default(false),
});

/** A leaving banker's book moves to someone else in one step; every change has its own audit row. */
export const userHandover = defineCommand({
  schema,
  roles: MANAGERS,
  handsOff: true,
  handler: ({ db, actor, input, now, sight }) => {
    const { from, to } = requirePair(db, actor, sight, input);
    const wants = (type: HandoverType) => input.include.includes(type);
    const found = handoverItems(db, sight, from.id, to.id, input.include);
    const keptCount = keptForTableau(db, from.id);
    const related: AuditEntry[] = [];
    if (wants('deals')) {
      related.push(
        ...moveDeals(
          db,
          sight,
          found.deals.map((i) => i.id),
          to,
          actor.id,
          now,
        ),
      );
    }
    if (wants('tasks')) {
      related.push(...moveTasks(db, sight, from, to, now));
    }
    for (const [type, how] of Object.entries(SIMPLE) as [HandoverType, Moved][]) {
      if (wants(type)) {
        related.push(
          ...reassignRows(
            db,
            how,
            found[type].map((i) => i.id),
            to,
            now,
          ),
        );
      }
    }
    if (input.deactivate) {
      related.push(...disableUser(db, from.id, now));
    }
    const outcome = reload(db, 'users', 'user', from.id, from);
    // Counted before the person is disabled: a disabled manager no longer holds the lock.
    const keptInTableau = wants('companies') ? keptCount : 0;
    return { ...outcome, result: { ...(outcome.result as object), keptInTableau }, related };
  },
});

export const userHandoverCommands: CommandRegistry = { 'user.handover': userHandover };

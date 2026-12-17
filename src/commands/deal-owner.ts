import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED, unitOfUser, visibleSql } from '../auth/scope.ts';
import { unitVisible } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { recordDealEvent } from './deal-support.ts';
import type { DealRow } from './deal-support.ts';
import type { AuditEntry } from './gateway.ts';
import { reload, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

export const LEAVES_SIGHT_CODE = 'leaves_sight';

/** Whether handing work to this person puts it in a team the actor cannot see. */
export function ownerLeavesSight(db: DatabaseSync, sight: Sight, ownerId: string | null): boolean {
  return ownerId !== null && !unitVisible(sight, unitOfUser(db, ownerId));
}

/** A hand-off out of the actor's sight needs an explicit yes; the message says what it costs. */
export function requireConfirmedHandOff(
  db: DatabaseSync,
  sight: Sight,
  ownerId: string | null,
  confirmed: boolean,
): void {
  if (!confirmed && ownerLeavesSight(db, sight, ownerId)) {
    throw new AppError(
      409,
      'You will no longer see this deal after the change. Only an admin or a manager above that team can move it back. Confirm to continue.',
      LEAVES_SIGHT_CODE,
    );
  }
}

/**
 * A deal follows its new owner's team (its tasks, notes and folder follow by trigger); unassigning
 * keeps the team it is in. Written last, because afterwards the actor may no longer see the deal,
 * and the move is derived data: no version bump of its own.
 */
function followOwner(db: DatabaseSync, deal: DealRow, ownerId: string | null): DealRow {
  const unitId = ownerId ? unitOfUser(db, ownerId) : deal.unit_id;
  if (unitId === deal.unit_id) {
    return deal;
  }
  db.prepare(`UPDATE ${SIGHT_CHECKED} deals SET unit_id = ? WHERE id = ?`).run(unitId, deal.id);
  return { ...deal, unit_id: unitId };
}

/**
 * The deal's open tasks that the old owner held pass to the new owner; finished tasks stay. An
 * unassigned deal's tasks that wait with no owner (stage tasks) pass to its first owner.
 */
function moveOpenTasks(
  db: DatabaseSync,
  sight: Sight,
  deal: DealRow,
  ownerId: string,
  now: string,
): AuditEntry[] {
  const tasks = db
    .prepare(
      `SELECT t.* FROM tasks t
       WHERE t.deal_id = ? AND t.status = 'open' AND t.owner_id IS ? AND ${visibleSql(sight, 'tasks', 't')}`,
    )
    .all(deal.id, deal.owner_id) as Row[];
  return tasks.map((before) => {
    updateRow(db, 'tasks', before.id, now, { owner_id: ownerId });
    const { recordId, after } = reload(db, 'tasks', 'task', before.id, before);
    return { recordType: 'task', recordId, before, after };
  });
}

type Reassign = { dealId: string; ownerId: string | null; actorId: string; now: string };

/** Sets the owner, records the event, moves the open tasks, then moves the deal to the owner's team. */
export function reassignDeal(db: DatabaseSync, sight: Sight, before: DealRow, change: Reassign) {
  updateRow(db, 'deals', change.dealId, change.now, { owner_id: change.ownerId });
  recordDealEvent(db, {
    dealId: change.dealId,
    kind: 'owner',
    fromStageId: null,
    toStageId: null,
    actorId: change.actorId,
    at: change.now,
  });
  const related = change.ownerId
    ? moveOpenTasks(db, sight, before, change.ownerId, change.now)
    : [];
  const changed = reload(db, 'deals', 'deal', change.dealId, before);
  return { ...changed, after: followOwner(db, changed.after as DealRow, change.ownerId), related };
}

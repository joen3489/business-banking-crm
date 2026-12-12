import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { mondayOf } from '../../domain/forecast.ts';
import { shortDate } from '../../insights/format.ts';
import { formatWholeDollars } from '../../money.ts';

export type ChangeKind =
  'New' | 'Moved stage' | 'Amount changed' | 'Won' | 'Lost' | 'Close date slipped';

export type PipelineChange = { kind: ChangeKind; dealId: string; name: string; detail: string };

export type WeekChanges = { week: string | null; changes: PipelineChange[] };

/** Display order of the change kinds. */
export const CHANGE_KINDS: readonly ChangeKind[] = [
  'New',
  'Moved stage',
  'Amount changed',
  'Won',
  'Lost',
  'Close date slipped',
];

type Row = {
  id: string;
  name: string;
  status: 'open' | 'won' | 'lost';
  then_stage: string | null;
  now_stage: string;
  then_amount: number | null;
  now_amount: number | null;
  closed_amount: number | null;
  then_close: string | null;
  now_close: string | null;
  closed_on: string | null;
};

const money = (cents: number | null) => (cents === null ? 'no amount' : formatWholeDollars(cents));

/** The newest saved week before this week; it is "last week" unless a snapshot was missed. */
function lastSnapshotWeek(db: DatabaseSync, sight: Sight, today: string): string | null {
  const row = db
    .prepare(
      `SELECT max(s.week_of) AS week FROM deal_snapshots s JOIN deals d ON d.id = s.deal_id
       WHERE s.week_of < ? AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(mondayOf(today)) as { week: string | null };
  return row.week;
}

function change(row: Row, kind: ChangeKind, detail: string): PipelineChange {
  return { kind, dealId: row.id, name: row.name, detail };
}

/** What happened to a deal that was open in the saved week. */
function savedChanges(row: Row): PipelineChange[] {
  if (row.status === 'won') {
    return [change(row, 'Won', money(row.closed_amount ?? row.now_amount))];
  }
  if (row.status === 'lost') {
    return [change(row, 'Lost', money(row.then_amount))];
  }
  const found: PipelineChange[] = [];
  if (row.then_stage !== row.now_stage) {
    found.push(change(row, 'Moved stage', `${row.then_stage} to ${row.now_stage}`));
  }
  if (row.then_amount !== row.now_amount) {
    found.push(
      change(row, 'Amount changed', `${money(row.then_amount)} to ${money(row.now_amount)}`),
    );
  }
  if (row.then_close && row.now_close && row.now_close > row.then_close) {
    found.push(
      change(
        row,
        'Close date slipped',
        `${shortDate(row.then_close)} to ${shortDate(row.now_close)}`,
      ),
    );
  }
  return found;
}

/** A deal that was not in the saved week: new while open, or opened and closed within the week. */
function addedChange(row: Row, week: string): PipelineChange[] {
  if (row.status === 'open') {
    return [change(row, 'New', money(row.now_amount))];
  }
  const closedSince = row.closed_on !== null && row.closed_on >= week;
  if (!closedSince) {
    return [];
  }
  return row.status === 'won'
    ? [change(row, 'Won', money(row.closed_amount ?? row.now_amount))]
    : [change(row, 'Lost', money(row.now_amount))];
}

const SELECT = `SELECT d.id, d.name, d.status, ds.name AS now_stage, d.amount_cents AS now_amount,
       d.closed_amount_cents AS closed_amount, d.expected_close_on AS now_close, d.closed_on`;

/**
 * Changes among the deals in scope since the viewer's last weekly snapshot: new deals, stage
 * moves, amount changes, won, lost and later close dates. `ownerId` narrows to one banker's deals.
 */
export function changesSinceLastWeek(
  db: DatabaseSync,
  sight: Sight,
  ownerId: string | null,
  today: string,
): WeekChanges {
  const week = lastSnapshotWeek(db, sight, today);
  if (!week) {
    return { week: null, changes: [] };
  }
  const owner = ownerId ? 'AND d.owner_id = ?' : '';
  const ownerParams = ownerId ? [ownerId] : [];
  const saved = db
    .prepare(
      `${SELECT}, ss.name AS then_stage, s.amount_cents AS then_amount,
              s.expected_close_on AS then_close
       FROM deal_snapshots s JOIN deals d ON d.id = s.deal_id
       JOIN pipeline_stages ss ON ss.id = s.stage_id JOIN pipeline_stages ds ON ds.id = d.stage_id
       WHERE s.week_of = ? ${owner} AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .all(week, ...ownerParams) as Row[];
  const added = db
    .prepare(
      `${SELECT}, NULL AS then_stage, NULL AS then_amount, NULL AS then_close
       FROM deals d JOIN pipeline_stages ds ON ds.id = d.stage_id
       WHERE ${visibleSql(sight, 'deals', 'd')} ${owner}
         AND NOT EXISTS (SELECT 1 FROM deal_snapshots s WHERE s.week_of = ? AND s.deal_id = d.id)`,
    )
    .all(...ownerParams, week) as Row[];
  const changes = [
    ...saved.flatMap((row) => savedChanges(row)),
    ...added.flatMap((row) => addedChange(row, week)),
  ].sort(
    (left, right) =>
      CHANGE_KINDS.indexOf(left.kind) - CHANGE_KINDS.indexOf(right.kind) ||
      left.name.localeCompare(right.name),
  );
  return { week, changes };
}

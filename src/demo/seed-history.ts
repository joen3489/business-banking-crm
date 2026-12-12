/**
 * Gives the demo's deals a past. The commands that build the demo stamp every deal and event with
 * the moment of seeding, so each deal would read "0 days in stage". This moves each deal's
 * creation, stage entry and history back by a believable, repeatable number of days.
 */
import type { DatabaseSync } from 'node:sqlite';
import { addDays } from '../domain/key-dates.ts';

type DealRow = {
  id: string;
  status: string;
  closed_on: string | null;
  position: number;
};

/** Days a deal has sat in its current stage: shorter late in the pipeline, a few stuck for weeks. */
export function demoDaysInStage(position: number, index: number): number {
  const base = [4, 9, 12, 16, 6, 4][position] ?? 5;
  const stuck = index % 6 === 0 ? 24 : 0;
  return base + ((index * 5) % 11) + stuck;
}

function stamp(day: string, order: number): string {
  return `${day}T${String(9 + (order % 8)).padStart(2, '0')}:15:00.000Z`;
}

const NO_UPDATE = `CREATE TRIGGER deal_events_no_update BEFORE UPDATE ON deal_events
BEGIN
  SELECT RAISE(ABORT, 'deal_events is append-only');
END`;

/** Events are append-only, so the seed lifts that guard for its one rewrite and puts it back. */
function moveEvents(db: DatabaseSync, moves: Array<[string, number]>): void {
  db.exec('DROP TRIGGER deal_events_no_update');
  const update = db.prepare('UPDATE deal_events SET at = ? WHERE id = ?');
  moves.forEach(([at, id]) => update.run(at, id));
  db.exec(NO_UPDATE);
}

/** Run after the deals exist and before anything reads their age. */
export function seedDealHistory(db: DatabaseSync, today: string): void {
  const deals = db
    .prepare(
      `SELECT d.id, d.status, d.closed_on, s.position FROM deals d
       JOIN pipeline_stages s ON s.id = d.stage_id ORDER BY d.rowid`,
    )
    .all() as DealRow[];
  const setDeal = db.prepare('UPDATE deals SET created_at = ?, stage_entered_at = ? WHERE id = ?');
  const events = db.prepare('SELECT id FROM deal_events WHERE deal_id = ? ORDER BY id');
  const moves: Array<[string, number]> = [];
  deals.forEach((deal, index) => {
    const open = deal.status === 'open';
    const entered = open ? addDays(today, -demoDaysInStage(deal.position, index)) : deal.closed_on;
    const created = addDays(entered ?? today, -(20 + deal.position * 9 + ((index * 7) % 13)));
    setDeal.run(stamp(created, index), stamp(entered ?? today, index), deal.id);
    const ids = events.all(deal.id) as Array<{ id: number }>;
    ids.forEach((event, order) => {
      const last = order === ids.length - 1;
      const span = Math.round(((order + 1) / ids.length) * daysBetween(created, entered ?? today));
      moves.push([stamp(last ? (entered ?? today) : addDays(created, span), index), event.id]);
    });
  });
  moveEvents(db, moves);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** A deal's history events (stage moves, owner and amount changes) and their words. */
import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { formatWholeDollars } from '../../money.ts';
import { CONTACT_DEALS_SQL } from './deal-data.ts';

export type HistoryRow = {
  id: number;
  deal_id: string;
  deal_name: string;
  kind: string;
  status: string;
  amount_cents: number | null;
  from_stage: string | null;
  to_stage: string | null;
  owner_name: string | null;
  actor_name: string;
  human: number;
  at: string;
};

/** The key a history event sorts by within one timestamp; it compares like an activity id. */
export function eventKey(id: number): string {
  return `e${String(id).padStart(12, '0')}`;
}

/** Events of one deal (`deal`) or of every deal a contact is on (`contact`), newest first. */
export function dealEvents(
  db: DatabaseSync,
  scope: { deal: string } | { contact: string },
  page: { before?: [string, string] | null; limit: number },
  sight: Sight,
): HistoryRow[] {
  const params: (string | number)[] = [];
  let where = `${visibleSql(sight, 'deal_events', 'e')} AND ${visibleSql(sight, 'deals', 'd')} AND e.deal_id = ?`;
  if ('deal' in scope) {
    params.push(scope.deal);
  } else {
    where = `${visibleSql(sight, 'deal_events', 'e')} AND ${visibleSql(sight, 'deals', 'd')}
      AND e.deal_id IN (${CONTACT_DEALS_SQL})`;
    params.push(scope.contact, scope.contact);
  }
  if (page.before) {
    where += " AND (e.at < ? OR (e.at = ? AND 'e' || printf('%012d', e.id) < ?))";
    params.push(page.before[0], page.before[0], page.before[1]);
  }
  return db
    .prepare(
      `SELECT e.id, e.deal_id, d.name AS deal_name, e.kind, e.status, e.amount_cents,
              f.name AS from_stage, t.name AS to_stage,
              o.display_name AS owner_name, COALESCE(a.display_name, e.actor_id) AS actor_name,
              e.human, e.at
       FROM deal_events e
       JOIN deals d ON d.id = e.deal_id
       LEFT JOIN pipeline_stages f ON f.id = e.from_stage_id
       LEFT JOIN pipeline_stages t ON t.id = e.to_stage_id
       LEFT JOIN users o ON o.id = e.owner_id
       LEFT JOIN users a ON a.id = e.actor_id
       WHERE ${where} ORDER BY e.at DESC, e.id DESC LIMIT ${page.limit}`,
    )
    .all(...params) as HistoryRow[];
}

function describeStage(event: HistoryRow, to: string): string {
  if (event.status === 'won') {
    const amount =
      event.amount_cents === null ? '' : ` for ${formatWholeDollars(event.amount_cents)}`;
    return `Won in ${to}${amount}`;
  }
  return event.status === 'lost'
    ? `Marked lost (${to})`
    : `Moved from ${event.from_stage ?? 'a stage'} to ${to}`;
}

/** One history event in words. */
export function describeEvent(event: HistoryRow): string {
  const to = event.to_stage ?? 'a stage';
  const amount = event.amount_cents === null ? 'none' : formatWholeDollars(event.amount_cents);
  const words: Record<string, string> = {
    created: `Created in ${to}`,
    owner: event.owner_name ? `Owner set to ${event.owner_name}` : 'Owner cleared: Unassigned',
    amount: `Amount changed to ${amount}`,
    reopened: `Reopened at ${to}`,
  };
  return event.kind === 'stage' ? describeStage(event, to) : (words[event.kind] ?? event.kind);
}

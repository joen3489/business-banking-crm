import type { DatabaseSync } from 'node:sqlite';
import type { AuditRow } from './record-changes.ts';

type Image = Record<string, unknown>;

function parse(json: string | null): Image | null {
  return json ? (JSON.parse(json) as Image) : null;
}

function teamName(db: DatabaseSync, id: unknown): string {
  const row = db.prepare('SELECT name FROM units WHERE id = ?').get(String(id)) as
    { name: string } | undefined;
  return row?.name ?? 'a removed team';
}

function wallSentence(db: DatabaseSync, after: Image): string {
  const name = String(after.name ?? teamName(db, after.id));
  return after.segregated === 1 ? `Walled ${name}` : `Removed the wall from ${name}`;
}

function linkSentence(db: DatabaseSync, row: AuditRow): string {
  const link = parse(row.after_json) ?? parse(row.before_json) ?? {};
  const pair = `${teamName(db, link.unit_a_id)} ↔ ${teamName(db, link.unit_b_id)}`;
  if (row.command === 'unitLink.remove') {
    return `Unlinked ${pair}`;
  }
  return `${row.before_json ? 'Changed link' : 'Linked'} ${pair} (${String(link.effect)})`;
}

function teamSentence(db: DatabaseSync, row: AuditRow, after: Image): string | null {
  const name = String(after.name ?? '');
  const sentences: Record<string, () => string> = {
    'unit.setSegregated': () => wallSentence(db, after),
    'unit.create': () => `Created team ${name}`,
    'unit.rename': () => `Renamed team to ${name}`,
    'unit.move': () => `Moved team ${name} under ${teamName(db, after.parent_id)}`,
    'unit.archive': () => `Archived team ${name}`,
    'unit.restore': () => `Restored team ${name}`,
  };
  return sentences[row.command]?.() ?? null;
}

function reviewSentence(after: Image): string {
  const note = after.note ? ` Note: ${String(after.note)}` : '';
  const counts = `${String(after.people)} people, ${String(after.inactive)} inactive over 90 days`;
  return `Reviewed who has access (${counts}).${note}`;
}

/** A plain sentence for team, wall, link and access review commands; null for every other command. */
export function readableChange(db: DatabaseSync, row: AuditRow): string | null {
  if (row.command === 'accessReview.mark') {
    return reviewSentence(parse(row.after_json) ?? {});
  }
  if (row.command.startsWith('unitLink.')) {
    return linkSentence(db, row);
  }
  const after = parse(row.after_json);
  return after && row.command.startsWith('unit.') ? teamSentence(db, row, after) : null;
}

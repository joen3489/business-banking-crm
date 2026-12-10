import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import type { Actor } from '../auth/actor.ts';
import { insertActivity, linkAudit } from '../commands/activity-store.ts';
import type { AuditEntry } from '../commands/gateway.ts';
import { requireRow, updateRow } from '../commands/shared.ts';
import type { Row } from '../commands/shared.ts';
import type { ConceptIntake } from './concept-schema.ts';
import { lostReasonLabel } from './concept-stage.ts';

const SUBJECT = 'Business Banking Concept conversation';

/** The note's text: outcome line, summary, excerpt and both links, plus any extra line. */
function noteBody(input: ConceptIntake, extra: string[]): string {
  const { status, reason } = input.outcome;
  const outcome = reason ? `${status} (${lostReasonLabel(reason)})` : status;
  return [
    `Concept outcome: ${outcome}. Concept stage: ${input.stage}.`,
    ...extra,
    '',
    'Summary',
    input.summary,
    '',
    'Transcript excerpt',
    input.transcriptExcerpt,
    '',
    `Banker room: ${input.roomUrl}`,
    `Draft memo: ${input.memoUrl}`,
  ].join('\n');
}

type NoteTargets = { dealId: string; contactId: string };

/** Creates the deal's one maintained note, or updates it in place; returns its audit entries. */
export function writeNote(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  input: ConceptIntake,
  targets: NoteTargets,
  extra: string[],
): AuditEntry[] {
  const existing = db
    .prepare(
      `SELECT a.id FROM activities a
       WHERE a.concept_deal_id = ? AND ${visibleSql(SYSTEM_SIGHT, 'activities', 'a')}`,
    )
    .get(targets.dealId) as { id: string } | undefined;
  const body = noteBody(input, extra);
  if (existing) {
    const before = requireRow<Row>(db, 'activities', existing.id, 'Activity');
    updateRow(db, 'activities', existing.id, now, { subject: SUBJECT, body });
    const after = requireRow<Row>(db, 'activities', existing.id, 'Activity');
    return [{ recordType: 'activity', recordId: existing.id, before, after }];
  }
  const id = insertActivity(db, actor, now, {
    kind: 'note',
    occurredAt: input.updatedAt,
    subject: SUBJECT,
    body,
    origin: 'concept',
    linkSource: 'concept',
    conceptDealId: targets.dealId,
    targets: { dealId: targets.dealId, contactId: targets.contactId },
  });
  const created = requireRow<Row>(db, 'activities', id, 'Activity');
  return [
    { recordType: 'activity', recordId: id, before: null, after: created },
    ...linkAudit(db, id),
  ];
}

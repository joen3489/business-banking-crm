import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { isLinkVisible, mayUnlinkEmail } from '../mail/message-access.ts';
import { defineCommand } from './gateway.ts';
import { WRITERS, idField, refuseIf, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

type LinkRow = Record<string, string | null> & { id: string };
type EmailActivity = Row & { mail_message_id: string | null };

type Chosen = { link: LinkRow; extras: LinkRow[] };

/** The link asked for plus the extra company and deal links ticked with it, each checked like a single unlink. */
function chooseLinks(
  db: DatabaseSync,
  actor: Actor,
  input: { id: string; linkId: string; alsoLinkIds: string[] },
): Chosen {
  const sight = sightOf(db, actor);
  // The activity was checked by requireRow; a link to a deal or loan the actor cannot see is not there.
  const find = (linkId: string) => {
    const row = db
      .prepare(`SELECT ${SIGHT_CHECKED} * FROM activity_links WHERE id = ? AND activity_id = ?`)
      .get(linkId, input.id) as LinkRow | undefined;
    return row && isLinkVisible(db, sight, row) ? row : undefined;
  };
  const link = find(input.linkId);
  if (!link) {
    throw new AppError(404, 'Logged email not found');
  }
  const extras = [...new Set(input.alsoLinkIds)]
    .filter((linkId) => linkId !== input.linkId)
    .map((linkId) => {
      const extra = find(linkId);
      if (!extra || !(extra.company_id || extra.deal_id)) {
        throw new AppError(404, 'Logged email not found');
      }
      return extra;
    });
  for (const each of [link, ...extras]) {
    if (!mayUnlinkEmail(db, actor, input.id, each)) {
      throw new AppError(403, 'Only the mailbox owner, the record owner or an admin can unlink');
    }
  }
  return { link, extras };
}

/**
 * Takes a logged email off one record's timeline, and off the company and deal links ticked with
 * it. The links go; the message stays in the owner's mailbox, and the stored copy stays for
 * retention. When no link is left, the logged activity goes too. Every link must be one the actor
 * may unlink: admins, the banker whose mailbox holds the message and the owner of the record.
 * Audit rows carry ids only, never the subject or body.
 */
export const mailUnlinkMessage = defineCommand({
  schema: z.strictObject({
    id: idField,
    linkId: idField,
    alsoLinkIds: z.array(idField).max(50).default([]),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input }) => {
    const activity = requireRow<EmailActivity>(db, 'activities', input.id, 'Email');
    if (!activity.mail_message_id) {
      throw new AppError(404, 'Logged email not found');
    }
    const { link, extras } = chooseLinks(db, actor, input);
    const left = db
      .prepare(`SELECT ${SIGHT_CHECKED} count(*) AS n FROM activity_links WHERE activity_id = ?`)
      .get(input.id) as { n: number };
    const removed = left.n === extras.length + 1;
    if (removed) {
      refuseIf(
        db,
        `SELECT ${SIGHT_CHECKED} 1 FROM sequence_sends WHERE activity_id = ?`,
        [input.id],
        409,
        'This email belongs to a sequence send; hide it from timelines instead',
      );
    }
    for (const each of [link, ...extras]) {
      db.prepare(`DELETE ${SIGHT_CHECKED} FROM activity_links WHERE id = ?`).run(each.id);
    }
    if (removed) {
      db.prepare(`DELETE ${SIGHT_CHECKED} FROM activities WHERE id = ?`).run(input.id);
    }
    const gone = {
      recordType: 'activity',
      recordId: input.id,
      before: { id: input.id, version: activity.version, kind: 'email' },
      after: null,
    };
    const extraEntries = extras.map((each) => ({
      recordType: 'activity_link',
      recordId: each.id,
      before: each,
      after: null,
    }));
    return {
      recordType: 'activity_link',
      recordId: link.id,
      before: link,
      after: null,
      result: { id: input.id, version: activity.version, activityRemoved: removed },
      related: [...extraEntries, ...(removed ? [gone] : [])],
    };
  },
});

export const mailStaffCommands = { 'mail.unlinkMessage': mailUnlinkMessage };

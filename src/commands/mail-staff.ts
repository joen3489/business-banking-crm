import { z } from 'zod';
import { AppError } from '../errors.ts';
import { mayUnlinkEmail } from '../mail/message-access.ts';
import { defineCommand } from './gateway.ts';
import { WRITERS, idField, refuseIf, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

type LinkRow = Record<string, string | null> & { id: string };
type EmailActivity = Row & { mail_message_id: string | null };

/**
 * Takes a logged email off one record's timeline. The link goes; the message stays in the owner's
 * mailbox, and the stored copy stays for retention. When this was the only link, the logged
 * activity goes too. Allowed for admins, the banker whose mailbox holds the message and the owner
 * of the record. Audit rows carry ids only, never the subject or body.
 */
export const mailUnlinkMessage = defineCommand({
  schema: z.strictObject({ id: idField, linkId: idField }),
  roles: WRITERS,
  handler: ({ db, actor, input }) => {
    const activity = requireRow<EmailActivity>(db, 'activities', input.id, 'Email');
    const link = db
      .prepare('SELECT * FROM activity_links WHERE id = ? AND activity_id = ?')
      .get(input.linkId, input.id) as LinkRow | undefined;
    if (!activity.mail_message_id || !link) {
      throw new AppError(404, 'Logged email not found');
    }
    if (!mayUnlinkEmail(db, actor, input.id, link)) {
      throw new AppError(403, 'Only the mailbox owner, the record owner or an admin can unlink');
    }
    const others = db
      .prepare('SELECT count(*) AS n FROM activity_links WHERE activity_id = ? AND id <> ?')
      .get(input.id, input.linkId) as { n: number };
    const removed = others.n === 0;
    if (removed) {
      refuseIf(
        db,
        'SELECT 1 FROM sequence_sends WHERE activity_id = ?',
        [input.id],
        409,
        'This email belongs to a sequence send; hide it from timelines instead',
      );
    }
    db.prepare('DELETE FROM activity_links WHERE id = ?').run(input.linkId);
    if (removed) {
      db.prepare('DELETE FROM activities WHERE id = ?').run(input.id);
    }
    const gone = {
      recordType: 'activity',
      recordId: input.id,
      before: { id: input.id, version: activity.version, kind: 'email' },
      after: null,
    };
    return {
      recordType: 'activity_link',
      recordId: link.id,
      before: link,
      after: null,
      result: { id: input.id, version: activity.version, activityRemoved: removed },
      related: removed ? [gone] : [],
    };
  },
});

export const mailStaffCommands = { 'mail.unlinkMessage': mailUnlinkMessage };

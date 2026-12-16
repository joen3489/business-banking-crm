import { z } from 'zod';
import { AppError } from '../errors.ts';
import { classifyInbound } from '../sequences/inbound.ts';
import { defineCommand } from './gateway.ts';
import { decide, pageStateOf } from './mail-store.ts';
import { messageSchema } from './mail-sync.ts';
import { WRITERS, idField, outcome } from './shared.ts';
import type { Row } from './shared.ts';

type FillConnection = Row & { user_id: string; mailbox: string };

const fillSchema = z.strictObject({
  connectionId: idField,
  messages: z.array(messageSchema).max(500),
  staffDomains: z.array(z.string().max(255)).max(100),
});

/**
 * Fills the banker's private list from one page of a fresh inbox read, when the list is turned on.
 * Every message goes through the same checks as a sync (drafts, invitations, CRM private, the
 * banker's exclusions, the sensitive-number screen, staff-only mail, contacts), so only one that
 * reaches "not a contact" is kept, and only its sender, subject, time and message id. Nothing else is
 * stored and no skip is counted twice. The audit row holds counts only.
 */
export const mailUnloggedFill = defineCommand({
  schema: fillSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== 'system:mail') {
      throw new AppError(403, 'Only mail sync reads the inbox');
    }
    const connection = db
      .prepare(
        "SELECT * FROM mail_connections WHERE id = ? AND status = 'active' AND keep_unlogged = 1",
      )
      .get(input.connectionId) as FillConnection | undefined;
    if (!connection) {
      throw new AppError(409, 'The private list is not on for an active Outlook connection');
    }
    const state = pageStateOf({
      db,
      actor,
      now,
      connectionId: connection.id,
      userId: connection.user_id,
      mailbox: connection.mailbox,
      folder: 'inbox',
      staffDomains: input.staffDomains,
    });
    const before = { id: connection.id, version: connection.version };
    const ordinary = input.messages.filter((message) => classifyInbound(message) !== 'bounce');
    ordinary.forEach((message) => decide(state, message));
    const after = { ...before, read: input.messages.length };
    return {
      ...outcome('mail_unlogged_fill', connection.id, before, after),
      related: state.related,
    };
  },
});

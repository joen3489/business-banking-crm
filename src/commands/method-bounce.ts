import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import { WRITERS, idField, requireRow, updateRow, versionOf } from './shared.ts';
import type { Row } from './shared.ts';

type MethodRow = Row & { contact_id: string; kind: string; bounced_at: string | null };

/**
 * Clears the bounce flag by hand, for an address that works again. The short note is required and
 * is kept in the audit entry; enrolling in a sequence works again straight away.
 */
export const contactMethodClearBounce = defineCommand({
  schema: z.strictObject({ id: idField, note: z.string().trim().min(1).max(200) }),
  roles: WRITERS,
  currentVersion: versionOf('contact_methods'),
  handler: ({ db, input, now }) => {
    const before = requireRow<MethodRow>(db, 'contact_methods', input.id, 'Contact method');
    if (before.kind !== 'email' || !before.bounced_at) {
      throw new AppError(409, 'This address is not flagged as bouncing');
    }
    updateRow(db, 'contact_methods', input.id, now, { bounced_at: null });
    return {
      recordType: 'contact_method',
      recordId: input.id,
      before: { id: input.id, version: before.version, bounced_at: before.bounced_at },
      after: { id: input.id, version: before.version + 1, bounced_at: null, note: input.note },
      result: { id: input.id, version: before.version + 1 },
    };
  },
});

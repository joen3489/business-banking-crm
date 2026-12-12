import { z } from 'zod';
import { ROLES } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import { ADMIN_ONLY, findRow, idField, insertRow, reload } from './shared.ts';

/**
 * Adds a person before their first sign-in, so an import can name them as an owner. The first
 * Entra sign-in with the same email claims the row (see docs/auth.md); the role there comes from Entra.
 */
export const userPreRegister = defineCommand({
  schema: z.strictObject({
    email: z.string().trim().toLowerCase().pipe(z.email()),
    displayName: z.string().trim().min(1).max(200),
    role: z.enum(ROLES as [string, ...string[]]),
    unitId: idField,
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    const unit = findRow<{ archived_at: string | null }>(db, 'units', input.unitId);
    if (!unit || unit.archived_at) {
      throw new AppError(400, 'Choose a team that exists and is not archived');
    }
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(input.email)) {
      throw new AppError(409, 'Someone with this email is already in the CRM');
    }
    const id = insertRow(db, 'users', now, {
      email: input.email,
      display_name: input.displayName,
      role: input.role,
      status: 'active',
      unit_id: input.unitId,
    });
    return reload(db, 'users', 'user', id, null);
  },
});

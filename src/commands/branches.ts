import { z } from 'zod';
import { defineCommand } from './gateway.ts';
import {
  ADMIN_ONLY,
  idField,
  insertRow,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const nameField = z.string().trim().min(1).max(120);

export const branchCreate = defineCommand({
  schema: z.strictObject({ name: nameField }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    const id = insertRow(db, 'branches', now, { name: input.name });
    return reload(db, 'branches', 'branch', id, null);
  },
});

export const branchRename = defineCommand({
  schema: z.strictObject({ id: idField, name: nameField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('branches'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'branches', input.id, 'Branch');
    updateRow(db, 'branches', input.id, now, { name: input.name });
    return reload(db, 'branches', 'branch', input.id, before);
  },
});

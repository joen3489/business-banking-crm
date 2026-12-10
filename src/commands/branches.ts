import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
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

function setArchived(archived: boolean) {
  return defineCommand({
    schema: z.strictObject({ id: idField }),
    roles: ADMIN_ONLY,
    currentVersion: versionOf('branches'),
    handler: ({ db, input, now }) => {
      const before = requireRow<Row & { archived: number }>(db, 'branches', input.id, 'Branch');
      if (Boolean(before.archived) === archived) {
        throw new AppError(409, `This branch is already ${archived ? 'archived' : 'active'}`);
      }
      updateRow(db, 'branches', input.id, now, { archived: archived ? 1 : 0 });
      return reload(db, 'branches', 'branch', input.id, before);
    },
  });
}

/** Archived branches leave the pickers; users and records that hold one keep it. */
export const branchArchiveCommands: CommandRegistry = {
  'branch.archive': setArchived(true),
  'branch.restore': setArchived(false),
};

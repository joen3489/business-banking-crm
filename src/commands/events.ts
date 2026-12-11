import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ADMIN_ONLY,
  WRITERS,
  idField,
  insertRow,
  isoDate,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const TABLE = 'events';

export const eventFields = {
  name: z.string().trim().min(1).max(120),
  heldOn: isoDate,
  location: optionalText(120),
};

type EventRow = Row & { archived_at: string | null };

/** Anyone who can write adds an event, inline from the card form or on its own. */
const create = defineCommand({
  schema: z.strictObject(eventFields),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const id = insertRow(db, TABLE, now, {
      name: input.name,
      held_on: input.heldOn,
      location: input.location,
      created_by: actor.id,
    });
    return reload(db, TABLE, 'event', id, null);
  },
});

const update = defineCommand({
  schema: z.strictObject({ id: idField, ...eventFields }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf(TABLE),
  handler: ({ db, input, now }) => {
    const before = requireRow<EventRow>(db, TABLE, input.id, 'Event');
    updateRow(db, TABLE, input.id, now, {
      name: input.name,
      held_on: input.heldOn,
      location: input.location,
    });
    return reload(db, TABLE, 'event', input.id, before);
  },
});

function archiveCommand(archive: boolean) {
  return defineCommand({
    schema: z.strictObject({ id: idField }),
    roles: ADMIN_ONLY,
    currentVersion: versionOf(TABLE),
    handler: ({ db, input, now }) => {
      const before = requireRow<EventRow>(db, TABLE, input.id, 'Event');
      if ((before.archived_at !== null) === archive) {
        throw new AppError(409, `Event is already ${archive ? 'archived' : 'active'}`);
      }
      updateRow(db, TABLE, input.id, now, { archived_at: archive ? now : null });
      return reload(db, TABLE, 'event', input.id, before);
    },
  });
}

export const eventCommands: CommandRegistry = {
  'event.create': create,
  'event.update': update,
  'event.archive': archiveCommand(true),
  'event.restore': archiveCommand(false),
};

import { z } from 'zod';
import { hideableFor, isHideableField, stageNeedsShown } from '../domain/hidden-fields.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { MANAGERS, idField, reload, requireRow, updateRow, versionOf } from './shared.ts';
import type { Row } from './shared.ts';

const hiddenField = z.string().refine(isHideableField, 'is not a field a pipeline can hide');

/**
 * Sets which optional built-in deal fields a pipeline hides. Values stay stored; a field a stage of
 * this pipeline requires cannot be hidden.
 */
const hideFields = defineCommand({
  schema: z.strictObject({ id: idField, hidden: z.array(hiddenField).max(20) }),
  roles: MANAGERS,
  currentVersion: versionOf('pipelines'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row & { kind: string }>(db, 'pipelines', input.id, 'Pipeline');
    const hidden = [...new Set(input.hidden)].sort();
    const offered = new Set(hideableFor(before.kind).map(([key]) => key));
    if (hidden.some((key) => !offered.has(key))) {
      throw new AppError(400, 'A relationship pipeline has no requested amount or loan terms');
    }
    const refusal = stageNeedsShown(db, input.id, hidden);
    if (refusal) {
      throw new AppError(409, refusal);
    }
    updateRow(db, 'pipelines', input.id, now, {
      hidden_fields: hidden.length ? hidden.join(',') : null,
    });
    return reload(db, 'pipelines', 'pipeline', input.id, before);
  },
});

export const pipelineFieldCommands: CommandRegistry = {
  'pipeline.hideFields': hideFields,
};

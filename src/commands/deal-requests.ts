import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { configuredDateOf } from '../dates.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  idField,
  insertRow,
  isoDate,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

export type RequestStatus = 'requested' | 'received' | 'waived';

export type DealRequestRow = Row & {
  deal_id: string;
  label: string;
  requested_on: string;
  status: RequestStatus;
  received_on: string | null;
  position: number;
};

const MAX_ITEMS = 40;
const labelField = z.string().trim().min(1, 'Name the document').max(200);

function requireRequest(db: DatabaseSync, id: string): DealRequestRow {
  return requireRow<DealRequestRow>(db, 'deal_requests', id, 'Document request');
}

function nextPosition(db: DatabaseSync, dealId: string): number {
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} coalesce(max(position), -1) + 1 AS next FROM deal_requests WHERE deal_id = ?`,
    )
    .get(dealId) as { next: number };
  return row.next;
}

/**
 * Adds one or more named documents to a deal's request list, each requested on the given day (today
 * by default). A name the list already holds while still outstanding is skipped, not doubled.
 */
const add = defineCommand({
  schema: z.strictObject({
    dealId: idField,
    labels: z.array(labelField).min(1, 'Choose or name at least one document').max(20),
    requestedOn: isoDate.optional(),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    requireRow<Row>(db, 'deals', input.dealId, 'Deal');
    const open = db
      .prepare(
        `${SIGHT_CHECKED} SELECT lower(label) AS label FROM deal_requests WHERE deal_id = ? AND status = 'requested'`,
      )
      .all(input.dealId) as { label: string }[];
    const held = new Set(open.map((row) => row.label));
    const fresh = [...new Set(input.labels)].filter((label) => !held.has(label.toLowerCase()));
    if (fresh.length === 0) {
      throw new AppError(409, 'Those documents are already on the list');
    }
    if (open.length + fresh.length > MAX_ITEMS) {
      throw new AppError(400, `A deal can have at most ${MAX_ITEMS} outstanding requests`);
    }
    const requestedOn = input.requestedOn ?? configuredDateOf(now);
    let position = nextPosition(db, input.dealId);
    const entries: AuditEntry[] = fresh.map((label) => {
      const id = insertRow(db, 'deal_requests', now, {
        deal_id: input.dealId,
        label,
        requested_on: requestedOn,
        status: 'requested',
        position: position++,
        created_by: actor.id,
      });
      const after = requireRequest(db, id);
      return { recordType: 'deal_request', recordId: id, before: null, after };
    });
    const [first, ...rest] = entries as [AuditEntry, ...AuditEntry[]];
    return {
      ...first,
      result: { id: input.dealId, version: 1, added: entries.length },
      related: rest,
    };
  },
});

type Change = { status: RequestStatus; received_on: string | null };

/** A versioned change of one request's status, refused when it is already there. */
function statusCommand(
  extra: z.ZodRawShape,
  change: (input: Record<string, unknown>) => Change,
  already: string,
) {
  return defineCommand({
    schema: z.strictObject({ id: idField, ...extra }),
    roles: WRITERS,
    currentVersion: versionOf('deal_requests'),
    handler: ({ db, input, now }) => {
      const before = requireRequest(db, (input as { id: string }).id);
      const next = change(input as Record<string, unknown>);
      if (before.status === next.status) {
        throw new AppError(409, already);
      }
      updateRow(db, 'deal_requests', before.id, now, next);
      return reload(db, 'deal_requests', 'deal_request', before.id, before);
    },
  });
}

const receive = statusCommand(
  { receivedOn: isoDate },
  (input) => ({ status: 'received', received_on: input.receivedOn as string }),
  'This document is already marked received',
);
const waive = statusCommand(
  {},
  () => ({ status: 'waived', received_on: null }),
  'This document is already marked not needed',
);
const reopen = statusCommand(
  {},
  () => ({ status: 'requested', received_on: null }),
  'This document is already outstanding',
);

const remove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('deal_requests'),
  handler: ({ db, input }) => {
    const before = requireRequest(db, input.id);
    db.prepare(`${SIGHT_CHECKED} DELETE FROM deal_requests WHERE id = ?`).run(before.id);
    return {
      recordType: 'deal_request',
      recordId: before.id,
      before,
      after: null,
      result: { id: before.id, version: before.version },
    };
  },
});

export const dealRequestCommands: CommandRegistry = {
  'dealRequest.add': add,
  'dealRequest.receive': receive,
  'dealRequest.waive': waive,
  'dealRequest.reopen': reopen,
  'dealRequest.remove': remove,
};

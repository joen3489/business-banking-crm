import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ZodType } from 'zod';
import type { Actor, Role } from '../auth/actor.ts';
import { ANONYMOUS_ACTOR } from '../auth/actor.ts';
import { assertOutcomeVisible, withAmbientSight } from '../auth/scope.ts';
import { loadSight } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { clearChoiceCache, collectArchivedUses, useChoiceDatabase } from '../domain/choices.ts';
import { AppError } from '../errors.ts';
import { requireArchivedChoicesAlreadyHeld } from './archived-choices.ts';
import { describeIssues, fieldIssues } from './messages.ts';
import { screenInput } from './screen.ts';

const envelopeSchema = z.strictObject({
  command: z.string(),
  idempotencyKey: z.string().min(1).max(200),
  expectedVersion: z.number().int().positive().optional(),
  input: z.unknown(),
});

export type CommandRequest = z.infer<typeof envelopeSchema>;

function parseEnvelope(raw: unknown): CommandRequest {
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, `Invalid request: ${describeIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

export type AuditEntry = {
  recordType: string;
  recordId: string;
  before: unknown;
  after: unknown;
  /** The approved proposal this change came from. Only `proposal.approve` sets it. */
  proposalId?: string;
  /** System heartbeats only: a run that changed nothing worth auditing writes no audit row. */
  skipAudit?: boolean;
};

export type HandlerOutcome = AuditEntry & {
  result: unknown;
  /** Other records the handler changed; each gets its own audit row in the same transaction. */
  related?: AuditEntry[];
};

export type HandlerContext<Input> = {
  db: DatabaseSync;
  actor: Actor;
  input: Input;
  now: string;
  /** What the actor may see, loaded from the database when the command began (never from the actor). */
  sight: Sight;
  /** Present when the gateway runs the handler; `proposal.approve` needs it to run the inner command. */
  registry?: CommandRegistry;
};

export type CommandDefinition<Input = never> = {
  schema: ZodType<Input>;
  roles: readonly Role[];
  /** Present on commands that change an existing row: returns its current version. */
  currentVersion?: (db: DatabaseSync, input: Input) => number | undefined;
  /** With `currentVersion`: a command that also creates the row, so a missing row needs no version. */
  createsWhenMissing?: boolean;
  /**
   * The command deliberately moves work out of the actor's sight (a hand-off to another team), so its
   * `after` rows need not be visible to the actor. Its `before` rows still must be.
   */
  handsOff?: boolean;
  /** Written only by the server itself: the JSON command API refuses it (403), whatever the role. */
  internal?: true;
  handler: (context: HandlerContext<Input>) => HandlerOutcome;
};

export type CommandRegistry = Record<string, CommandDefinition<never>>;

export function defineCommand<Input>(
  definition: CommandDefinition<Input>,
): CommandDefinition<never> {
  return definition as unknown as CommandDefinition<never>;
}

/** Commands the mail runner repeats every few minutes under random keys: no receipt, no hashing. */
const HEARTBEAT_COMMANDS: readonly string[] = [
  'mail.recordSync',
  'mail.storeMessages',
  'mail.prune',
];
const HEARTBEAT_ACTOR = 'system:mail';

/** A record page view is logged by whoever opens the page, with no receipt or audit row: `record_views` is the log. */
function isHeartbeat(actor: Actor, command: string): boolean {
  return (
    command === 'recordView.log' ||
    (actor.id === HEARTBEAT_ACTOR && HEARTBEAT_COMMANDS.includes(command))
  );
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : 1));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashRequest(actor: Actor, request: CommandRequest): string {
  const scoped = { actor: actor.id, request };
  return createHash('sha256').update(stableStringify(scoped)).digest('hex');
}

function findReceipt(db: DatabaseSync, actorId: string, key: string, hash: string): unknown {
  const row = db
    .prepare('SELECT request_hash, result FROM receipts WHERE actor_id = ? AND idempotency_key = ?')
    .get(actorId, key) as { request_hash: string; result: string } | undefined;
  if (!row) {
    return undefined;
  }
  if (row.request_hash !== hash) {
    throw new AppError(409, 'Idempotency key was already used for a different request');
  }
  return { replayed: JSON.parse(row.result) as unknown };
}

function lookupCommand(registry: CommandRegistry, command: string) {
  const definition = Object.hasOwn(registry, command) ? registry[command] : undefined;
  if (!definition) {
    throw new AppError(400, `Unknown command: ${command}`);
  }
  return definition as unknown as CommandDefinition<unknown>;
}

/** First check of every command, before input, version or receipts: a caller without the role learns nothing. */
function requireRole(definition: CommandDefinition<unknown>, actor: Actor, command: string): void {
  if (!(definition.roles as readonly string[]).includes(actor.role)) {
    throw new AppError(403, `Role ${actor.role} may not run ${command}`);
  }
}

export function checkVersion(
  db: DatabaseSync,
  definition: CommandDefinition<unknown>,
  input: unknown,
  expected: number | undefined,
): void {
  if (!definition.currentVersion) {
    if (expected !== undefined) {
      throw new AppError(400, 'This command does not take a version number');
    }
    return;
  }
  const current = definition.currentVersion(db, input);
  if (current === undefined && expected === undefined && definition.createsWhenMissing) {
    return;
  }
  if (expected === undefined) {
    throw new AppError(400, 'A version number is required');
  }
  if (current === undefined) {
    throw new AppError(404, 'Record not found');
  }
  if (current !== expected) {
    throw new AppError(
      409,
      `Stale version: expected ${expected}, current ${current}`,
      'stale_version',
    );
  }
}

export function validateInput(definition: CommandDefinition<unknown>, input: unknown): unknown {
  const parsed = definition.schema.safeParse(input);
  if (!parsed.success) {
    const { issues } = parsed.error;
    throw new AppError(400, describeIssues(issues), undefined, fieldIssues(issues));
  }
  return parsed.data;
}

/** Only an import may link a record to a source record, and the source record must be unclaimed. */
function checkSourceRecord(db: DatabaseSync, actor: Actor, input: unknown): void {
  for (const id of sourceRecordIds(input)) {
    checkOneSourceRecord(db, actor, id);
  }
}

/** The input's own sourceRecordId, and those of the files it carries (taxFile.add). */
function sourceRecordIds(input: unknown): string[] {
  const value = input as { sourceRecordId?: unknown; files?: unknown } | null;
  const files = Array.isArray(value?.files) ? (value.files as { sourceRecordId?: unknown }[]) : [];
  return [value?.sourceRecordId, ...files.map((file) => file?.sourceRecordId)].filter(
    (id): id is string => typeof id === 'string' && id !== '',
  );
}

/** Tables with a `source_record_id` column; a source record may be claimed by one row in all of them. */
export const SOURCED_TABLES: readonly string[] = [
  'companies',
  'contacts',
  'memberships',
  'referral_sources',
  'deals',
  'loans',
  'activities',
  'tasks',
];

function checkOneSourceRecord(db: DatabaseSync, actor: Actor, id: string): void {
  if (!actor.id.startsWith('import:')) {
    throw new AppError(403, 'Only an import may set sourceRecordId');
  }
  const open = db.prepare("SELECT 1 FROM source_records WHERE id = ? AND record_id = ''").get(id);
  const claimed = SOURCED_TABLES.some((table) =>
    db.prepare(`SELECT 1 FROM ${table} WHERE source_record_id = ?`).get(id),
  );
  if (!open || claimed) {
    throw new AppError(400, 'sourceRecordId is unknown or already linked');
  }
}

function runInTransaction(
  db: DatabaseSync,
  actor: Actor,
  request: CommandRequest,
  registry: CommandRegistry,
): unknown {
  const definition = lookupCommand(registry, request.command);
  requireRole(definition, actor, request.command);
  const heartbeat = isHeartbeat(actor, request.command);
  const hash = heartbeat ? '' : hashRequest(actor, request);
  const receipt = heartbeat ? undefined : findReceipt(db, actor.id, request.idempotencyKey, hash);
  if (receipt) {
    return (receipt as { replayed: unknown }).replayed;
  }
  const now = new Date().toISOString();
  const outcome = runNested(
    db,
    actor,
    request.command,
    registry,
    request.input,
    request.expectedVersion,
    now,
  );
  for (const entry of [outcome, ...(outcome.related ?? [])]) {
    if (!(heartbeat && entry.skipAudit)) {
      writeAudit(db, actor, request.command, entry, now);
    }
  }
  if (heartbeat) {
    return outcome.result;
  }
  db.prepare(
    `INSERT INTO receipts (actor_id, idempotency_key, request_hash, result, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(actor.id, request.idempotencyKey, hash, JSON.stringify(outcome.result), now);
  return outcome.result;
}

/**
 * Looks up, validates, role-checks and version-checks a command, then runs its handler. It writes no
 * receipt and no audit row: the caller returns the outcome (as `related`) and owns the transaction.
 */
export function runNested(
  db: DatabaseSync,
  actor: Actor,
  command: string,
  registry: CommandRegistry,
  rawInput: unknown,
  expectedVersion: number | undefined,
  now: string,
): HandlerOutcome {
  const definition = lookupCommand(registry, command);
  requireRole(definition, actor, command);
  useChoiceDatabase(db);
  const sight = loadSight(db, actor);
  return withAmbientSight(sight, () => {
    const { result: input, uses } = collectArchivedUses(() => validateInput(definition, rawInput));
    screenInput(command, input);
    checkSourceRecord(db, actor, input);
    checkVersion(db, definition, input, expectedVersion);
    const outcome = definition.handler({ db, actor, input, now, sight, registry });
    requireArchivedChoicesAlreadyHeld(uses, outcome);
    assertOutcomeVisible(db, sight, outcome, definition.handsOff === true);
    return outcome;
  });
}

function writeAudit(
  db: DatabaseSync,
  actor: Actor,
  command: string,
  outcome: AuditEntry,
  now: string,
): void {
  db.prepare(
    `INSERT INTO audit_log
       (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json,
        proposal_id, via)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    now,
    actor.id,
    actor.role,
    command,
    outcome.recordType,
    outcome.recordId,
    outcome.before == null ? null : JSON.stringify(outcome.before),
    outcome.after == null ? null : JSON.stringify(outcome.after),
    outcome.proposalId ?? null,
    actor.via ?? null,
  );
}

export function execute(
  db: DatabaseSync,
  actor: Actor,
  rawRequest: unknown,
  registry: CommandRegistry,
): unknown {
  if (actor.id === ANONYMOUS_ACTOR.id) {
    throw new AppError(401, 'Sign in required');
  }
  const request = parseEnvelope(rawRequest);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = runInTransaction(db, actor, request, registry);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    clearChoiceCache(db);
    throw error;
  }
}

export type DryRun = { result: unknown; changes: AuditEntry[] };

/**
 * Runs a command exactly as `execute` would, then rolls everything back: nothing is written, no
 * receipt is kept. Returns the result and the audit entries the command would have written.
 */
export function dryRun(
  db: DatabaseSync,
  actor: Actor,
  rawRequest: unknown,
  registry: CommandRegistry,
): DryRun {
  if (actor.id === ANONYMOUS_ACTOR.id) {
    throw new AppError(401, 'Sign in required');
  }
  const request = parseEnvelope(rawRequest);
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const { input, command, expectedVersion } = request;
    const outcome = runNested(db, actor, command, registry, input, expectedVersion, now);
    const { result, related, ...main } = outcome;
    return { result, changes: [main, ...(related ?? [])] };
  } finally {
    db.exec('ROLLBACK');
    clearChoiceCache(db);
  }
}

/**
 * Runs a command inside a transaction the caller already opened (BEGIN is not issued here).
 * The command runs in a savepoint, so a failure undoes only that command and the caller's
 * transaction stays usable. The caller owns COMMIT and ROLLBACK. Used by the importer.
 */
export function executeWithin(
  db: DatabaseSync,
  actor: Actor,
  rawRequest: unknown,
  registry: CommandRegistry,
): unknown {
  if (actor.id === ANONYMOUS_ACTOR.id) {
    throw new AppError(401, 'Sign in required');
  }
  const request = parseEnvelope(rawRequest);
  db.exec('SAVEPOINT command');
  try {
    const result = runInTransaction(db, actor, request, registry);
    db.exec('RELEASE command');
    return result;
  } catch (error) {
    db.exec('ROLLBACK TO command');
    db.exec('RELEASE command');
    clearChoiceCache(db);
    throw error;
  }
}

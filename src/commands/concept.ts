import type { DatabaseSync } from 'node:sqlite';
import { pipelineProducts } from '../domain/products.ts';
import { SIGHT_CHECKED, visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { PRODUCTS, labelOf } from '../domain/vocab.ts';
import { conceptPayloadSchema } from '../intake/concept-schema.ts';
import type { ConceptIntake } from '../intake/concept-schema.ts';
import { CONCEPT_ACTOR_ID, resolveParties } from '../intake/concept-records.ts';
import type { ConceptParties } from '../intake/concept-records.ts';
import { writeNote } from '../intake/concept-note.ts';
import {
  conceptControls,
  conceptKeyOf,
  conceptStageOf,
  lostReasonFor,
  moveToConceptStage,
  openDeadTask,
  pipelineKeyFor,
} from '../intake/concept-stage.ts';
import { recordDealEvent } from './deal-support.ts';
import type { DealRow } from './deal-support.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerContext, HandlerOutcome } from './gateway.ts';
import { insertRow, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

/** The actor the signed intake route runs as; the only actor `concept.intake` accepts. */
export const CONCEPT_ACTOR: Actor = {
  id: CONCEPT_ACTOR_ID,
  name: 'Business Banking Concept',
  role: 'admin',
  via: CONCEPT_ACTOR_ID,
};

const DEFAULT_PRODUCT: Record<string, string> = { sba: 'sba_7a', financing: 'term_loan' };

const intakeSchema = z.strictObject({
  ...conceptPayloadSchema.omit({ roomPath: true, memoPath: true }).shape,
  roomUrl: z.url(),
  memoUrl: z.url(),
});

type Context = HandlerContext<ConceptIntake>;

/** The product the concept names when it is one of the pipeline's, else the track's default. */
function productFor(db: DatabaseSync, input: ConceptIntake, pipelineId: string): string {
  const wanted = input.product?.trim().toLowerCase();
  const offered = pipelineProducts(db, pipelineId);
  const match = offered.find(
    ([value, label]) => value === wanted || label.toLowerCase() === wanted,
  );
  if (match) {
    return match[0];
  }
  return DEFAULT_PRODUCT[input.track] ?? 'deposits';
}

function pipelineFor(context: Context): { id: string } {
  const key = pipelineKeyFor(context.input.track);
  const row = context.db.prepare('SELECT id FROM pipelines WHERE key = ?').get(key) as
    { id: string } | undefined;
  if (!row) {
    throw new AppError(409, `The ${key} pipeline is missing`);
  }
  return row;
}

function createDeal(context: Context, parties: ConceptParties): string {
  const { db, input, now } = context;
  const pipeline = pipelineFor(context);
  const wanted = conceptKeyOf(input.stage) ?? 'new';
  const stage = conceptStageOf(db, pipeline.id, wanted) ?? conceptStageOf(db, pipeline.id, 'new');
  if (!stage) {
    throw new AppError(409, 'The pipeline has no stage for new concept deals');
  }
  const product = productFor(db, input, pipeline.id);
  const id = insertRow(db, 'deals', now, {
    name: `${input.business.name} ${labelOf(PRODUCTS, product)}`,
    company_id: parties.company.id,
    pipeline_id: pipeline.id,
    stage_id: stage.id,
    product,
    requested_amount_cents: input.amountCents ?? null,
    amount_cents: input.amountCents ?? null,
    probability_bps: stage.default_probability_bps,
    stage_entered_at: now,
    primary_contact_id: parties.contact.id,
    referral_source_id: parties.referralSourceId,
    origin: 'concept',
    concept_case_id: input.caseId,
    concept_updated_at: input.updatedAt,
    concept_room_url: input.roomUrl,
    concept_memo_url: input.memoUrl,
    created_by: CONCEPT_ACTOR_ID,
  });
  db.prepare(
    `INSERT INTO deal_contacts ${SIGHT_CHECKED} (deal_id, contact_id, role, created_by, created_at)
     VALUES (?, ?, 'decision_maker', ?, ?)`,
  ).run(id, parties.contact.id, CONCEPT_ACTOR_ID, now);
  recordDealEvent(db, {
    dealId: id,
    kind: 'created',
    fromStageId: null,
    toStageId: stage.id,
    actorId: CONCEPT_ACTOR_ID,
    at: now,
  });
  return id;
}

/** Closes the deal as lost through the existing deal.lose command. */
function runLose(context: Context, deal: DealRow, reason: string): AuditEntry {
  const { db, actor, now, registry } = context;
  if (!registry) {
    throw new AppError(500, 'Command registry unavailable');
  }
  const input = { id: deal.id, lostReason: reason };
  const lost = runNested(db, actor, 'deal.lose', registry, input, deal.version, now);
  return {
    recordType: lost.recordType,
    recordId: lost.recordId,
    before: lost.before,
    after: lost.after,
  };
}

/** Lost while the concept still controls the stage; otherwise a note and, with an owner, a task. */
function applyDead(context: Context, dealId: string): { entries: AuditEntry[]; extra: string[] } {
  const { db, actor, input, now } = context;
  const deal = requireRow<DealRow>(db, 'deals', dealId, 'Deal');
  const reason = lostReasonFor(input.outcome.reason);
  if (conceptControls(db, deal)) {
    return { entries: [runLose(context, deal, reason)], extra: ['The deal was moved to Lost.'] };
  }
  if (deal.status !== 'open') {
    return { entries: [], extra: [`The deal is already ${deal.status}; no task was opened.`] };
  }
  if (!deal.owner_id) {
    return { entries: [], extra: ['The deal has no owner, so no task was opened.'] };
  }
  const task = openDeadTask(db, actor, now, deal, deal.owner_id);
  return { entries: task ? [task] : [], extra: ['A task was opened for the deal owner.'] };
}

function dealOf(context: Context, dealId: string): DealRow {
  return requireRow<DealRow>(context.db, 'deals', dealId, 'Deal');
}

function updateExisting(context: Context, existing: DealRow): string {
  const { db, input, now } = context;
  updateRow(db, 'deals', existing.id, now, {
    concept_updated_at: input.updatedAt,
    concept_room_url: input.roomUrl,
    concept_memo_url: input.memoUrl,
  });
  return existing.id;
}

function existingDeal(context: Context): ConceptDeal | undefined {
  return context.db
    .prepare(
      `SELECT d.* FROM deals d
       WHERE d.concept_case_id = ? AND ${visibleSql(SYSTEM_SIGHT, 'deals', 'd')}`,
    )
    .get(context.input.caseId) as ConceptDeal | undefined;
}

type ConceptDeal = DealRow & { concept_updated_at: string; primary_contact_id: string | null };

/** The stage move and outcome for a post, then the maintained note; returns the audit entries. */
function applyChanges(context: Context, dealId: string, contactId: string): AuditEntry[] {
  const { db, actor, input, now } = context;
  const dead = input.outcome.status === 'dead';
  const moved = dead
    ? null
    : moveToConceptStage(db, actor, now, dealOf(context, dealId), input.stage);
  const outcome = dead ? applyDead(context, dealId) : { entries: [], extra: [] };
  const note = writeNote(db, actor, now, input, { dealId, contactId }, outcome.extra);
  return [...(moved ? [moved] : []), ...outcome.entries, ...note];
}

function contactOf(parties: ConceptParties | null, existing: ConceptDeal | undefined): string {
  return parties ? parties.contact.id : (existing?.primary_contact_id ?? '');
}

function applyIntake(context: Context, existing: ConceptDeal | undefined): HandlerOutcome {
  const { db, input, now } = context;
  const parties = existing ? null : resolveParties(db, now, input);
  const dealId = existing ? updateExisting(context, existing) : createDeal(context, parties!);
  const contactId = contactOf(parties, existing);
  const changes = applyChanges(context, dealId, contactId);
  const deal = dealOf(context, dealId);
  return {
    recordType: 'deal',
    recordId: dealId,
    before: existing ?? null,
    after: deal,
    result: { id: dealId, version: deal.version, result: existing ? 'updated' : 'created' },
    related: [...(parties?.audit ?? []), ...changes],
  };
}

const intake = defineCommand({
  schema: intakeSchema,
  roles: ['admin'],
  handler: (context) => {
    if (context.actor.id !== CONCEPT_ACTOR_ID) {
      throw new AppError(403, 'Only the concept intake may run concept.intake');
    }
    const existing = existingDeal(context);
    if (existing && context.input.updatedAt < existing.concept_updated_at) {
      return { ...unchanged(existing), result: { id: existing.id, result: 'ignored' } };
    }
    return applyIntake(context, existing);
  },
});

function unchanged(deal: Row): AuditEntry {
  return { recordType: 'deal', recordId: deal.id, before: deal, after: deal };
}

export const conceptCommands: CommandRegistry = { 'concept.intake': intake };

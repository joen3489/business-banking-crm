import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { requireManages } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { FORECAST_CATEGORIES } from '../domain/forecast.ts';
import { requireProductInPipeline } from '../domain/products.ts';
import { isRelationshipPipeline, requireProductForKind } from '../domain/relationships.ts';
import { requireRelationshipOf } from './relationship-deals.ts';
import { PRODUCTS, labelOf, vocabField } from '../domain/vocab.ts';
import { dealTermFields, termColumns } from './deal-terms.ts';
import { dealCloseCommands } from './deal-close.ts';
import { reassignDeal, requireConfirmedHandOff } from './deal-owner.ts';
import { firstStageOf, openStageOf, recordDealEvent, requireOpenDeal } from './deal-support.ts';
import type { DealRow } from './deal-support.ts';
import { adoptFirstReferral } from './referrals.ts';
import { requireStageRules } from './stage-rules.ts';
import { openStageTasksFor } from './stage-tasks.ts';
import { customOnCreate, withCustomValues } from './custom-values.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  idField,
  insertRow,
  optionalCount,
  optionalDate,
  optionalId,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';

const productField = vocabField(PRODUCTS);

/** Every link a deal writes must name a record that exists. */
function requireLinks(db: DatabaseSync, links: Record<string, string | null>): void {
  const tables: Record<string, [string, string]> = {
    primaryContactId: ['contacts', 'Contact'],
    referralSourceId: ['referral_sources', 'Referral source'],
    ownerId: ['users', 'Owner'],
  };
  for (const [field, id] of Object.entries(links)) {
    const [table, label] = tables[field] ?? [];
    if (id && table && label) {
      requireRow(db, table, id, label);
    }
  }
}

function requireReferralDate(sourceId: string | null, referredOn: string | null): void {
  if (referredOn && !sourceId) {
    throw new AppError(400, 'Choose the referral source for the referral date');
  }
}

type CreateTargets = { companyId: string; pipelineId: string; product: string };

/** The company and pipeline a new deal goes in: both open, and the product one of the pipeline's. */
function requireCreateTargets(db: DatabaseSync, actorId: string, input: CreateTargets) {
  const company = requireRow<{ id: string; legal_name: string; archived_at: string | null }>(
    db,
    'companies',
    input.companyId,
    'Company',
  );
  if (company.archived_at) {
    throw new AppError(409, 'This company is archived');
  }
  const pipeline = requireRow<{ archived: number }>(db, 'pipelines', input.pipelineId, 'Pipeline');
  if (pipeline.archived) {
    throw new AppError(409, 'This pipeline is archived');
  }
  // Imported history keeps the product and pipeline the source system had.
  if (!actorId.startsWith('import:')) {
    requireProductForKind(db, input.product, input.pipelineId);
    requireProductInPipeline(db, input.product, input.pipelineId);
  }
  return company;
}

const create = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    pipelineId: idField,
    name: optionalText(200),
    product: productField,
    requestedAmountCents: optionalCount,
    expectedCloseOn: optionalDate,
    // Left out: the actor owns it. Empty or null: Unassigned.
    ownerId: z.string().nullish(),
    primaryContactId: optionalId,
    referralSourceId: optionalId,
    referredOn: optionalDate,
    // The loan this deal renews; left out for new money.
    renewsLoanId: optionalId,
    // The relationship this product deal was added from ("Add a product deal").
    relationshipDealId: optionalId,
    ...dealTermFields,
    custom: customOnCreate,
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now, sight }) => {
    const company = requireCreateTargets(db, actor.id, input);
    requireRelationshipOf(db, sight, input.relationshipDealId, company.id);
    if (input.renewsLoanId) {
      requireRow(db, 'loans', input.renewsLoanId, 'Loan');
    }
    const ownerId = input.ownerId === undefined ? actor.id : input.ownerId || null;
    requireLinks(db, {
      primaryContactId: input.primaryContactId,
      referralSourceId: input.referralSourceId,
      ownerId,
    });
    requireReferralDate(input.referralSourceId, input.referredOn);
    const stage = firstStageOf(db, input.pipelineId);
    const id = insertRow(db, 'deals', now, {
      name: input.name ?? `${company.legal_name} ${labelOf(PRODUCTS, input.product)}`,
      company_id: company.id,
      pipeline_id: input.pipelineId,
      stage_id: stage.id,
      product: input.product,
      requested_amount_cents: input.requestedAmountCents,
      amount_cents: input.requestedAmountCents,
      probability_bps: stage.default_probability_bps,
      expected_close_on: input.expectedCloseOn,
      stage_entered_at: now,
      owner_id: ownerId,
      primary_contact_id: input.primaryContactId,
      referral_source_id: input.referralSourceId,
      referred_on: input.referredOn,
      renews_loan_id: input.renewsLoanId ?? null,
      relationship_deal_id: input.relationshipDealId,
      ...termColumns(input),
      origin: 'manual',
      created_by: actor.id,
    });
    recordDealEvent(db, {
      dealId: id,
      kind: 'created',
      fromStageId: null,
      toStageId: stage.id,
      actorId: actor.id,
      at: now,
    });
    const adopted = adoptFirstReferral(db, now, company.id, input.referralSourceId);
    const tasks = openStageTasksFor(db, id, { actorId: actor.id, now });
    const created = reload(db, 'deals', 'deal', id, null);
    const withReferral = { ...created, related: [...(adopted ? [adopted] : []), ...tasks] };
    return withCustomValues(db, withReferral, 'deal', input.custom, now, {
      product: input.product,
      pipelineId: input.pipelineId,
    });
  },
});

/**
 * The amount columns an update writes. A relationship deal's amount field is its estimated size,
 * kept apart from `amount_cents` so no total counts it beside its product deals.
 */
function amountColumns(
  db: DatabaseSync,
  before: DealRow,
  amountCents: number | null,
): { changed: boolean; columns: Record<string, number | null> } {
  if (isRelationshipPipeline(db, before.pipeline_id)) {
    return { changed: false, columns: { relationship_size_cents: amountCents } };
  }
  return { changed: amountCents !== before.amount_cents, columns: { amount_cents: amountCents } };
}

const update = defineCommand({
  schema: z.strictObject({
    id: idField,
    name: z.string().trim().min(1).max(200),
    // Empty for a relationship deal, which names no product.
    product: z
      .union([productField, z.literal('')])
      .nullish()
      .transform((value) => value ?? ''),
    expectedCloseOn: optionalDate,
    primaryContactId: optionalId,
    referralSourceId: optionalId,
    referredOn: optionalDate,
    amountCents: optionalCount,
    ...dealTermFields,
    // Left out or empty: the category stays as it is.
    forecastCategory: z.enum(FORECAST_CATEGORIES).nullish(),
  }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal');
    requireLinks(db, {
      primaryContactId: input.primaryContactId,
      referralSourceId: input.referralSourceId,
    });
    requireReferralDate(input.referralSourceId, input.referredOn);
    if (input.product !== before.product) {
      requireProductForKind(db, input.product, before.pipeline_id);
      requireProductInPipeline(db, input.product, before.pipeline_id);
    }
    const amount = amountColumns(db, before, input.amountCents);
    const amountChanged = amount.changed;
    if (amountChanged) {
      requireOpenDeal(before);
    }
    updateRow(db, 'deals', input.id, now, {
      name: input.name,
      product: input.product,
      expected_close_on: input.expectedCloseOn,
      primary_contact_id: input.primaryContactId,
      referral_source_id: input.referralSourceId,
      referred_on: input.referredOn,
      ...amount.columns,
      ...termColumns(input),
      forecast_category: input.forecastCategory ?? before.forecast_category,
    });
    if (amountChanged) {
      recordDealEvent(db, {
        dealId: input.id,
        kind: 'amount',
        fromStageId: null,
        toStageId: null,
        actorId: actor.id,
        at: now,
      });
    }
    const adopted = adoptFirstReferral(db, now, before.company_id, input.referralSourceId);
    const updated = reload(db, 'deals', 'deal', input.id, before);
    return adopted ? { ...updated, related: [adopted] } : updated;
  },
});

const setOwner = defineCommand({
  schema: z.strictObject({
    id: idField,
    ownerId: optionalId,
    confirmLeavesSight: z.boolean().default(false),
  }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  // Handing a deal to a team the actor cannot see is what a hand-off means.
  handsOff: true,
  handler: ({ db, actor, input, now, sight }) => {
    const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal');
    const takesUnowned = before.owner_id === null && input.ownerId === actor.id;
    if (!takesUnowned) {
      if (actor.role === 'banker') {
        throw new AppError(403, 'Bankers can only take a deal nobody owns; a manager reassigns it');
      }
      requireManages(sight, before.unit_id);
    }
    if (input.ownerId === before.owner_id) {
      throw new AppError(409, 'The deal already has that owner');
    }
    requireLinks(db, { ownerId: input.ownerId });
    requireConfirmedHandOff(db, sight, input.ownerId, input.confirmLeavesSight);
    const change = { dealId: input.id, ownerId: input.ownerId, actorId: actor.id, now };
    return reassignDeal(db, sight, before, change);
  },
});

const move = defineCommand({
  schema: z.strictObject({ id: idField, stageId: idField }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal');
    requireOpenDeal(before);
    const stage = openStageOf(db, before.pipeline_id, input.stageId);
    if (stage.id === before.stage_id) {
      throw new AppError(409, 'The deal is already on that stage');
    }
    requireStageRules(db, actor.id, before, stage);
    updateRow(db, 'deals', input.id, now, {
      stage_id: stage.id,
      stage_entered_at: now,
      probability_bps: stage.default_probability_bps,
    });
    recordDealEvent(db, {
      dealId: input.id,
      kind: 'stage',
      fromStageId: before.stage_id,
      toStageId: stage.id,
      actorId: actor.id,
      at: now,
    });
    const tasks = openStageTasksFor(db, input.id, { actorId: actor.id, now });
    return { ...reload(db, 'deals', 'deal', input.id, before), related: tasks };
  },
});

const setForecast = defineCommand({
  schema: z.strictObject({ id: idField, forecastCategory: z.enum(FORECAST_CATEGORIES) }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, input, now }) => {
    const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal');
    requireOpenDeal(before);
    updateRow(db, 'deals', input.id, now, { forecast_category: input.forecastCategory });
    return reload(db, 'deals', 'deal', input.id, before);
  },
});

/** B3a: this module's commands, spread into the registry in index.ts. */
export const dealCommands: CommandRegistry = {
  'deal.create': create,
  'deal.update': update,
  'deal.setOwner': setOwner,
  'deal.move': move,
  'deal.setForecast': setForecast,
  ...dealCloseCommands,
};

export { recordDealEvent } from './deal-support.ts';

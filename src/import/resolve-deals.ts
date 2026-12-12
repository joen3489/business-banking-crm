import type { DatabaseSync } from 'node:sqlite';
import { CellError, RowIssues } from './mappings.ts';
import { pipelineTarget, roleTarget, stageTarget, vocabularyTarget } from './mapping-lookup.ts';
import { ids, importedRecord, linkedRecord, productOf, userId } from './resolve-shared.ts';
import type { ResolveContext, Resolved, Values } from './resolve-shared.ts';

const MAPPING_PAGE = 'map it under Mappings on the Imports page (/admin/imports)';

/** The CRM pipeline and stage for the HubSpot names: the mapping lists first, then the same name. */
function stageOf(db: DatabaseSync, pipelineName: string, stageName: string) {
  const pipelineId = pipelineTarget(db, pipelineName);
  if (!pipelineId) {
    throw new CellError(`Pipeline "${pipelineName}" has no mapping; ${MAPPING_PAGE}`);
  }
  const stage = stageTarget(db, pipelineId, stageName);
  if (!stage) {
    throw new CellError(
      `Stage "${stageName}" in pipeline "${pipelineName}" has no mapping; ${MAPPING_PAGE}`,
    );
  }
  return { pipelineId, stageId: stage.id, stageKind: stage.kind };
}

const TERM_KEYS = [
  'rateBasisPoints',
  'termMonths',
  'amortizationMonths',
  'purpose',
  'collateral',
  'propertyAddress',
  'nextStep',
  'nextStepOn',
];

/** The loan terms of a deal row; blank cells stay null. */
function dealTerms(values: Values): Values {
  return Object.fromEntries(TERM_KEYS.map((key) => [key, values[key] ?? null]));
}

/** Runs one check; a cell problem is kept for the report and the row goes on to the next check. */
function checked<Result>(problems: string[], check: () => Result): Result | undefined {
  try {
    return check();
  } catch (error) {
    if (!(error instanceof CellError)) {
      throw error;
    }
    problems.push(error.message);
    return undefined;
  }
}

/** The stage of the row, or nothing when the row has no pipeline or stage to look up. */
function dealStage(db: DatabaseSync, values: Values) {
  const { pipelineName, stageName } = values;
  return typeof pipelineName === 'string' && typeof stageName === 'string'
    ? stageOf(db, pipelineName, stageName)
    : undefined;
}

/** The first company of a `;` list is the deal's company; the others are named in a warning. */
function dealCompany(db: DatabaseSync, cell: unknown, warnings: string[]): string | undefined {
  if (typeof cell !== 'string') {
    return undefined;
  }
  const [first = '', ...others] = String(cell)
    .split(';')
    .map((part) => part.trim());
  if (others.some(Boolean)) {
    warnings.push(`Only company ${first} is linked to the deal; not linked: ${others.join(', ')}`);
  }
  const found = importedRecord(db, first, 'company');
  if (!found) {
    throw new CellError(`Company ${first} has not been imported`);
  }
  return found;
}

export function dealData(context: ResolveContext, values: Values): Resolved {
  const { db } = context;
  const warnings: string[] = [];
  const problems: string[] = [];
  const stage = checked(problems, () => dealStage(db, values));
  const companyId = checked(problems, () => dealCompany(db, values.companySourceKey, warnings));
  const lost = stage ? checked(problems, () => lostOutcome(db, stage.stageKind, values)) : {};
  if (problems.length > 0 || !stage || !companyId) {
    throw new RowIssues(problems, values);
  }
  const contactKeys = (values.contactSourceKeys as string[] | null) ?? [];
  const contactIds = [
    ...new Set(contactKeys.map((key) => linkedRecord(db, key, 'contact', warnings))),
  ].filter((id): id is string => Boolean(id));
  return {
    data: {
      ...stage,
      companyId,
      primaryContactId: contactIds[0] ?? null,
      contactIds,
      contactRoles: contactRoles(db, values, contactKeys, warnings),
      referralSourceId: referralSourceNamed(db, values.referralSourceText, warnings),
      name: values.name,
      amountCents: values.amountCents,
      closeDate: values.closeDate,
      createdAt: values.createdAt,
      ownerId: userId(context, values.ownerEmail, warnings),
      product: productOf(db, values.productText),
      ...dealTerms(values),
      ...lost,
    },
    warnings,
    duplicate: null,
  };
}

/** The deal role of each associated contact, by position in the label list; unmapped labels are Other. */
function contactRoles(db: DatabaseSync, values: Values, keys: string[], warnings: string[]) {
  const labels = (values.contactLabels as string[] | null) ?? [];
  const roles: Record<string, string> = {};
  keys.forEach((key, index) => {
    const label = labels[index];
    const found = label ? roleTarget(db, label) : 'other';
    if (label && !found) {
      warnings.push(`Association label "${label}" has no mapping; contact ${key} gets role Other`);
    }
    const contactId = importedRecord(db, key, 'contact');
    if (contactId) {
      roles[contactId] = found ?? 'other';
    }
  });
  return roles;
}

/** The one active referral source with this name, or null with a warning. */
function referralSourceNamed(db: DatabaseSync, name: unknown, warnings: string[]): string | null {
  if (typeof name !== 'string') {
    return null;
  }
  const found = ids(
    db
      .prepare('SELECT id FROM referral_sources WHERE name = ? COLLATE NOCASE AND active = 1')
      .all(name),
  );
  if (found.length !== 1) {
    warnings.push(
      found.length
        ? `More than one referral source is named "${name}"; left empty`
        : `No referral source is named "${name}"; left empty`,
    );
  }
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** A lost deal records the member's outcome, from the mapped HubSpot reason; never a credit decision. */
function lostOutcome(db: DatabaseSync, stageKind: string, values: Values): Values {
  if (stageKind !== 'lost') {
    return {};
  }
  const reason = typeof values.lostReasonText === 'string' ? values.lostReasonText : null;
  if (!reason) {
    throw new CellError('A lost deal needs a Closed lost reason');
  }
  const lostReason = vocabularyTarget(db, 'lost_reason', reason);
  if (!lostReason) {
    throw new CellError(`Lost reason "${reason}" has no mapping`);
  }
  return { lostReason, lostDetail: null };
}

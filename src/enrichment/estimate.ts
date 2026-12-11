import type { DatabaseSync } from 'node:sqlite';
import { PEOPLE_MAX_UNITS } from '../commands/enrichment-start.ts';
import { currentEnrichment } from './config.ts';
import { apolloOrganizationId } from './query.ts';
import { PROVIDER_IDS } from './types.ts';
import type { ProviderId } from './types.ts';

/** The most a bulk run may look up in one go. */
export const RUN_MAX_COMPANIES = 50;

export type RunPlan = { providers: ProviderId[]; people: boolean };

/**
 * The most units a run would use at each provider: a company lookup for each company at each chosen
 * provider, and for people 10 more at Apollo (plus a company lookup first where Apollo has no
 * organization id yet).
 */
export function estimateRun(
  db: DatabaseSync,
  companyIds: string[],
  plan: RunPlan,
): Record<ProviderId, number> {
  const providers = currentEnrichment()?.providers;
  const units = Object.fromEntries(PROVIDER_IDS.map((id) => [id, 0])) as Record<ProviderId, number>;
  for (const id of plan.providers) {
    units[id] += companyIds.length * (providers?.[id].client?.unitsPerLookup ?? 1);
  }
  if (plan.people) {
    const each = providers?.apollo.client?.unitsPerLookup ?? 1;
    units.apollo += companyIds.reduce(
      (sum, companyId) => sum + peopleUnits(db, companyId, plan, each),
      0,
    );
  }
  return units;
}

/** 10 for the people, and a company lookup first when Apollo is not already asked and has no organization id. */
function peopleUnits(db: DatabaseSync, companyId: string, plan: RunPlan, each: number): number {
  const asked = plan.providers.includes('apollo') || apolloOrganizationId(db, companyId) !== null;
  return PEOPLE_MAX_UNITS + (asked ? 0 : each);
}

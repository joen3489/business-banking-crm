import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { domainOf } from './fields.ts';
import type { CompanyQuery } from './types.ts';

type CompanyLine = {
  legal_name: string;
  website: string | null;
  website_domain: string | null;
  city: string | null;
  state: string | null;
  naics_code: string | null;
};

/**
 * The only things about a company that may leave the credit union: its legal name, website domain,
 * city, state and NAICS code. It reads no member, loan, deal or note data.
 */
export function companyQuery(db: DatabaseSync, companyId: string): CompanyQuery {
  const company = db
    .prepare(
      `SELECT legal_name, website, website_domain, city, state, naics_code
       FROM companies WHERE id = ?`,
    )
    .get(companyId) as CompanyLine | undefined;
  if (!company) {
    throw new AppError(404, 'Company not found');
  }
  return {
    name: company.legal_name,
    domain: domainOf(company.website_domain) ?? domainOf(company.website),
    city: company.city,
    state: company.state,
    naics: company.naics_code,
  };
}

/** The month a unit is counted in, in the configured time zone. */
export function monthOf(configuredDate: string): string {
  return configuredDate.slice(0, 7);
}

/** Units a provider has used in a month, as its provider counted them. */
export function unitsUsed(db: DatabaseSync, provider: string, month: string): number {
  const row = db
    .prepare('SELECT units FROM enrichment_usage WHERE provider = ? AND month = ?')
    .get(provider, month) as { units: number } | undefined;
  return row?.units ?? 0;
}

/** The Apollo organization id a company lookup kept, which a people lookup is made by. */
export function apolloOrganizationId(db: DatabaseSync, companyId: string): string | null {
  const row = db
    .prepare(
      `SELECT value_text FROM company_profile_facts
       WHERE company_id = ? AND provider = 'apollo' AND field = 'organization_id'`,
    )
    .get(companyId) as { value_text: string } | undefined;
  return row?.value_text ?? null;
}

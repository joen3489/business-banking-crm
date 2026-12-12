import type { Kind } from './mappings.ts';

/** A source field that a re-import may change on an existing record: where the CRM keeps it. */
export type UpdateField = { field: string; column: string; label: string };

/** Fields a changed source row can update. Other changed columns are reported and left alone. */
export const UPDATABLE: Partial<Record<Kind, UpdateField[]>> = {
  companies: [
    { field: 'legalName', column: 'legal_name', label: 'Company name' },
    { field: 'website', column: 'website', label: 'Domain' },
    { field: 'phone', column: 'phone', label: 'Phone' },
    { field: 'city', column: 'city', label: 'City' },
    { field: 'state', column: 'state', label: 'State' },
    { field: 'postalCode', column: 'postal_code', label: 'Postal code' },
    { field: 'industry', column: 'industry', label: 'Industry' },
    { field: 'annualRevenueCents', column: 'annual_revenue_cents', label: 'Annual revenue' },
    { field: 'employeeCount', column: 'employee_count', label: 'Number of employees' },
  ],
  contacts: [
    { field: 'firstName', column: 'first_name', label: 'First name' },
    { field: 'lastName', column: 'last_name', label: 'Last name' },
    { field: 'title', column: 'title', label: 'Job title' },
  ],
  deals: [
    { field: 'name', column: 'name', label: 'Deal name' },
    { field: 'amountCents', column: 'amount_cents', label: 'Amount' },
    { field: 'closeDate', column: 'expected_close_on', label: 'Close date' },
    { field: 'product', column: 'product', label: 'Product' },
    { field: 'referralSourceId', column: 'referral_source_id', label: 'Referral source' },
  ],
  loans: [
    { field: 'balanceCents', column: 'current_balance_cents', label: 'Balance' },
    { field: 'rateBasisPoints', column: 'rate_bps', label: 'Rate' },
    { field: 'maturityOn', column: 'maturity_on', label: 'Maturity' },
    { field: 'product', column: 'product', label: 'Product' },
  ],
};

/** The same value, whether it came from a CSV cell or a database column. */
export function comparable(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

/** Source fields a re-import applies through `import.update` extras instead of plain field updates. */
export const EXTRA_FIELDS: Partial<Record<Kind, string[]>> = {
  companies: ['ownerEmail', 'createdAt'],
  contacts: ['email', 'phone', 'companySourceKey', 'ownerEmail', 'createdAt'],
  deals: [
    'ownerEmail',
    'stageName',
    'contactSourceKeys',
    'contactLabels',
    'referralSourceText',
    'createdAt',
  ],
};

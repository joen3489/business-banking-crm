import { z } from 'zod';
import { PROFILE_FIELDS, domainOf, stateCode } from '../enrichment/fields.ts';
import type { ProviderId } from '../enrichment/types.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { WRITERS, idField, reload, requireRow, updateRow, versionOf } from './shared.ts';
import type { Row, Value } from './shared.ts';

type FactRow = Row & {
  company_id: string;
  provider: ProviderId;
  field: string;
  value_text: string | null;
  value_cents: number | null;
  value_int: number | null;
  source_record_id: string;
};

function firstNaics(fact: FactRow): string {
  const code = String(fact.value_text).split(',')[0]?.trim() ?? '';
  if (!/^\d{2,10}$/.test(code)) {
    throw new AppError(400, 'That value is not a NAICS code the company can hold.');
  }
  return code;
}

/** The value to copy: the first NAICS code of a list, a state as its two-letter code, else as given. */
function suggestedValue(fact: FactRow, max: number | undefined): Value {
  const raw = fact.value_text ?? fact.value_cents ?? fact.value_int ?? null;
  if (fact.field === 'naics_codes') {
    return firstNaics(fact);
  }
  if (typeof raw === 'string' && max !== undefined && raw.length > max) {
    throw new AppError(400, 'That value is too long for the company field.');
  }
  return fact.field === 'state' && typeof raw === 'string' ? stateCode(raw).toUpperCase() : raw;
}

/** The company columns a provider value is copied into, or the plain reason it cannot be. */
function columnsFor(fact: FactRow): Record<string, Value> {
  const field = PROFILE_FIELDS[fact.field];
  if (!field?.column) {
    throw new AppError(400, 'That value cannot be copied into the company record.');
  }
  const columns: Record<string, Value> = { [field.column]: suggestedValue(fact, field.max) };
  if (fact.field === 'website_url') {
    columns.website_domain = domainOf(fact.value_text);
  }
  return columns;
}

/**
 * Copies one provider value into the company record, on the version the banker saw. The audit
 * entry of the company shows the old and new values; a second entry names the provider value.
 */
const companyAcceptProfileFact = defineCommand({
  schema: z.strictObject({
    id: idField,
    factId: idField,
    factVersion: z.number().int().positive(),
  }),
  roles: WRITERS,
  currentVersion: versionOf('companies'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'companies', input.id, 'Company');
    const fact = db
      .prepare('SELECT * FROM company_profile_facts WHERE id = ? AND company_id = ?')
      .get(input.factId, input.id) as FactRow | undefined;
    if (!fact) {
      throw new AppError(404, 'Provider value not found');
    }
    if (fact.version !== input.factVersion) {
      throw new AppError(409, 'That suggestion changed since the page was shown. Review it again.');
    }
    updateRow(db, 'companies', input.id, now, columnsFor(fact));
    const entry: AuditEntry = {
      recordType: 'company_profile_fact',
      recordId: fact.id,
      before: null,
      after: {
        companyId: input.id,
        provider: fact.provider,
        field: fact.field,
        sourceRecordId: fact.source_record_id,
        accepted: fact.value_text ?? fact.value_cents ?? fact.value_int,
      },
    };
    return { ...reload(db, 'companies', 'company', input.id, before), related: [entry] };
  },
});

export const enrichmentAcceptCommands: CommandRegistry = {
  'company.acceptProfileFact': companyAcceptProfileFact,
};

import { z } from 'zod';
import { acceptedColumns } from '../enrichment/accept.ts';
import type { ProviderId } from '../enrichment/types.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { WRITERS, idField, reload, requireRow, updateRow, versionOf } from './shared.ts';
import type { Row } from './shared.ts';

type FactRow = Row & {
  company_id: string;
  provider: ProviderId;
  field: string;
  value_text: string | null;
  value_cents: number | null;
  value_int: number | null;
  source_record_id: string;
};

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
    const value = fact.value_text ?? fact.value_cents ?? fact.value_int;
    updateRow(db, 'companies', input.id, now, acceptedColumns(fact.field, value ?? ''));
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

import { screenInput } from '../commands/screen.ts';
import { AppError } from '../errors.ts';
import { CellError } from './mappings.ts';
import { importedRecord, userId } from './resolve-shared.ts';
import type { ResolveContext, Resolved, Values } from './resolve-shared.ts';

/** The CRM's own refusal of an account, routing or Social Security number, as a row error. */
function refuseSensitive(values: Values, fields: Record<string, string>): void {
  for (const [field, label] of Object.entries(fields)) {
    const value = values[field];
    if (typeof value !== 'string') {
      continue;
    }
    try {
      screenInput('import.row', { [label]: value });
    } catch (error) {
      if (error instanceof AppError) {
        throw new CellError(error.message);
      }
      throw error;
    }
  }
}

const ASSOCIATIONS = [
  ['companySourceKeys', 'company'],
  ['contactSourceKeys', 'contact'],
  ['dealSourceKeys', 'deal'],
] as const;

/** The imported records a row's source keys name, by type; keys not imported are warnings. */
function associated(context: ResolveContext, values: Values, warnings: string[]) {
  const found: Record<string, string[]> = { company: [], contact: [], deal: [] };
  for (const [field, recordType] of ASSOCIATIONS) {
    const keys = Array.isArray(values[field]) ? (values[field] as string[]) : [];
    for (const key of keys) {
      const id = importedRecord(context.db, key, recordType);
      if (id) {
        found[recordType]?.push(id);
      } else {
        warnings.push(`${recordType} ${key} has not been imported; link left empty`);
      }
    }
  }
  return {
    companyIds: [...new Set(found.company)],
    contactIds: [...new Set(found.contact)],
    dealIds: [...new Set(found.deal)],
  };
}

/** One activity: its date and owner as the file gives them, linked to the records it names. */
export function activityData(context: ResolveContext, values: Values): Resolved {
  const warnings: string[] = [];
  refuseSensitive(values, { subject: 'Subject', body: 'Body' });
  if (!values.subject && !values.body) {
    throw new CellError('Enter a subject or a body');
  }
  const links = associated(context, values, warnings);
  if (links.companyIds.length + links.contactIds.length + links.dealIds.length === 0) {
    throw new CellError(
      'No company, contact or deal it names has been imported; import those first so the activity has a record to attach to',
    );
  }
  const ownerId = userId(context, values.ownerEmail, warnings) ?? context.adminUserId;
  const { kind, occurredAt, subject, body } = values;
  return {
    data: { kind, occurredAt, subject, body, ownerId, ...links },
    warnings,
    duplicate: null,
  };
}

/** One task: the first company, contact and deal it names; the others are named in a warning. */
export function taskData(context: ResolveContext, values: Values): Resolved {
  const warnings: string[] = [];
  refuseSensitive(values, { title: 'Title', notes: 'Notes' });
  const links = associated(context, values, warnings);
  const counts = { company: links.companyIds, contact: links.contactIds, deal: links.dealIds };
  for (const [name, ids] of Object.entries(counts)) {
    if (ids.length > 1) {
      warnings.push(`A task links one ${name}; only the first of the ${ids.length} is linked`);
    }
  }
  const ownerId = userId(context, values.ownerEmail, warnings) ?? context.adminUserId;
  const { title, dueOn, status, notes } = values;
  const data = {
    title,
    dueOn,
    notes,
    ownerId,
    status: status ?? 'open',
    companyId: links.companyIds[0] ?? null,
    contactId: links.contactIds[0] ?? null,
    dealId: links.dealIds[0] ?? null,
  };
  return { data, warnings, duplicate: null };
}

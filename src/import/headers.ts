import { sensitiveReason } from '../domain/sensitive.ts';
import { MAPPINGS } from './mappings.ts';
import type { Kind } from './mappings.ts';

/**
 * HubSpot's own export headers, by the header the CRM mapping reads. Capitalisation and spacing never
 * matter, so "Postal Code" and "postal  code" already match "Postal code"; only other wordings are here.
 */
const ASSOCIATIONS = {
  'Associated company record ID': ['Associated Company IDs', 'Associated Company ID'],
  'Associated contact record IDs': ['Associated Contact IDs', 'Associated Contact ID'],
  'Associated deal record IDs': ['Associated Deal IDs', 'Associated Deal ID'],
};

export const HEADER_ALIASES: Record<Kind, Record<string, string[]>> = {
  companies: {
    Domain: ['Company Domain Name', 'Domain Name'],
    Phone: ['Phone Number'],
    State: ['State/Region'],
    'Company owner email': ['Company owner'],
  },
  contacts: {
    Phone: ['Phone Number'],
    'Associated company record ID': ['Associated Company IDs', 'Associated Company ID'],
    'Contact owner email': ['Contact owner'],
  },
  deals: {
    'Associated company record ID': ['Associated Company IDs', 'Associated Company ID'],
    'Associated contact record IDs': ['Associated Contact IDs', 'Associated Contact ID'],
    'Deal owner email': ['Deal owner'],
  },
  memberships: {},
  loans: {},
  activities: {
    'Activity type': ['Type', 'Engagement type'],
    'Activity date': ['Date', 'Timestamp', 'Create Date', 'Created date'],
    'Activity owner email': ['Activity assigned to', 'Assigned to', 'Owner', 'Created by'],
    Subject: ['Title', 'Call title', 'Meeting name', 'Note title'],
    Body: ['Notes', 'Note body', 'Call notes', 'Meeting description', 'Description'],
    ...ASSOCIATIONS,
  },
  tasks: {
    Title: ['Task title', 'Task name', 'Subject'],
    'Due date': ['Due Date', 'Task due date'],
    Status: ['Task status'],
    'Task owner email': ['Task owner', 'Assigned to', 'Owner', 'Task assigned to'],
    Notes: ['Body', 'Description', 'Task notes'],
    ...ASSOCIATIONS,
  },
};

/** The columns an import of each kind is expected to find; the others are optional extras. */
const EXPECTED: Partial<Record<Kind, string[]>> = {
  companies: [
    'Company name',
    'Domain',
    'Phone',
    'City',
    'State',
    'Postal code',
    'Industry',
    'Annual revenue',
    'Number of employees',
    'Company owner email',
  ],
  contacts: [
    'First name',
    'Last name',
    'Email',
    'Phone',
    'Job title',
    'Associated company record ID',
    'Contact owner email',
  ],
  deals: [
    'Deal name',
    'Pipeline',
    'Deal stage',
    'Amount',
    'Close date',
    'Associated company record ID',
    'Associated contact record IDs',
    'Deal owner email',
  ],
  activities: [
    'Activity type',
    'Activity date',
    'Activity owner email',
    'Subject',
    'Body',
    'Associated company record ID',
    'Associated contact record IDs',
    'Associated deal record IDs',
  ],
  tasks: [
    'Title',
    'Due date',
    'Status',
    'Task owner email',
    'Associated company record ID',
    'Associated contact record IDs',
    'Associated deal record IDs',
  ],
};

const plain = (header: string) => header.trim().replace(/\s+/g, ' ').toLowerCase();

/** The CRM's header for each file header: an alias or another capitalisation becomes the mapping's name. */
export function canonicalHeaders(kind: Kind, headers: readonly string[]): string[] {
  const mapping = MAPPINGS[kind];
  const known = new Map<string, string>();
  const names = [mapping.keyHeader, ...mapping.columns.map((column) => column.header)];
  for (const name of names) {
    known.set(plain(name), name);
  }
  for (const [name, aliases] of Object.entries(HEADER_ALIASES[kind])) {
    for (const alias of aliases) {
      known.set(plain(alias), name);
    }
  }
  const taken = new Set<string>();
  return headers.map((header) => {
    const name = known.get(plain(header));
    // A second column for the same field stays under its own name, and so is reported as not read.
    const chosen = name && !taken.has(name) ? name : header.trim();
    taken.add(chosen);
    return chosen;
  });
}

/** The expected columns of a kind that the file does not have. */
export function missingColumns(kind: Kind, canonical: readonly string[]): string[] {
  const mapping = MAPPINGS[kind];
  const required = mapping.columns.filter((column) => column.required).map((c) => c.header);
  const expected = EXPECTED[kind] ?? required;
  return [mapping.keyHeader, ...expected].filter((name) => !canonical.includes(name));
}

type ColumnFacts = { columnCount: number; droppedColumns: string[]; missingColumns?: string[] };

/** The warning that leads a dry-run summary when columns are dropped or expected columns are absent; null when none. */
export function columnWarning(facts: ColumnFacts): string | null {
  const parts: string[] = [];
  if (facts.droppedColumns.length > 0) {
    const list = facts.droppedColumns.join(', ');
    parts.push(
      `${facts.droppedColumns.length} of ${facts.columnCount} columns will not be read: ${list}.`,
    );
  }
  const missing = facts.missingColumns ?? [];
  if (missing.length > 0) {
    parts.push(`Expected but missing from the file: ${missing.join(', ')}.`);
  }
  return parts.length > 0 ? `Check the columns. ${parts.join(' ')}` : null;
}

const NAME_HEADERS: Record<Kind, string[]> = {
  companies: ['Company name'],
  contacts: ['First name', 'Last name'],
  deals: ['Deal name'],
  memberships: ['holder_name'],
  loans: ['borrower_name'],
  activities: ['Subject'],
  tasks: ['Title'],
};

/** The record's name as the file gives it, to show beside a row number. */
export function rowName(kind: Kind, cells: Record<string, string>): string {
  const name = NAME_HEADERS[kind]
    .map((header) => cells[header] ?? '')
    .filter(Boolean)
    .join(' ');
  // A name with a number in it is never echoed onto a page or into a report.
  return sensitiveReason(name) ? '' : name;
}

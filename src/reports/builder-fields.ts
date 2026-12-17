import { visibleSql } from '../auth/scope.ts';
import { happenedSql } from '../domain/last-contact.ts';
import type { Sight } from '../auth/sight.ts';
import {
  ACTIVITY_DIRECTIONS,
  ACTIVITY_KINDS,
  ACTIVITY_ORIGINS,
  CALL_OUTCOMES,
  COMPETITORS,
  ENTITY_TYPES,
  LIFECYCLE_STAGES,
  LOAN_STATUSES,
  LOST_REASONS,
  PAYMENT_FREQUENCIES,
  PRODUCTS,
  PRODUCT_FAMILIES,
  REFERRAL_KINDS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
} from '../domain/vocab.ts';
import type { Vocabulary } from '../domain/vocab.ts';
import {
  companyPath,
  contactPath,
  dealPath,
  loanPath,
  memberPath,
  referralSourcePath,
  taskPath,
} from '../http/paths.ts';

/** A joined or nested table of work is written `{visible:table:alias}`; `bindSight` fills it in. */
export const VISIBLE_TOKEN = /\{visible:(\w+):(\w+)\}/g;

export type FieldType = 'money' | 'bps' | 'date' | 'text' | 'number' | 'user' | 'vocab';

/**
 * One column the builder may select, filter, group or sort on. `sql` is a literal written here,
 * never built from input. A `user` field shows a name; its filters compare `filterSql` (the id).
 */
export type BuilderField = {
  key: string;
  label: string;
  sql: string;
  type: FieldType;
  vocab?: Vocabulary;
  filterSql?: string;
};

export type BuilderObject = {
  key: string;
  label: string;
  /** The FROM clause with its joins. */
  from: string;
  /** A condition always applied (archived or hidden rows stay out). */
  where?: string;
  /** The row's own table when it is work: `[table, alias]`, limited to what the viewer sees. */
  scoped?: readonly [string, string];
  idSql: string;
  /** Where a row's record page lives and which column carries its name; absent when there is no page. */
  link?: { path: (id: string) => string; nameField: string };
  /** Other columns that name a record with a page: the field's key, SQL for that record's id, its page. */
  links?: { field: string; idSql: string; path: (id: string) => string }[];
  fields: BuilderField[];
};

function field(
  key: string,
  label: string,
  sql: string,
  type: FieldType,
  extra: Partial<BuilderField> = {},
): BuilderField {
  return { key, label, sql, type, ...extra };
}

function owner(column: string, label = 'Owner'): BuilderField {
  return field('owner', label, 'ou.display_name', 'user', { filterSql: column });
}

function relationshipManager(ownerSql: string): BuilderField {
  return field(
    'relationship_manager',
    'Relationship manager',
    `(SELECT rm.display_name FROM users rm WHERE rm.id = ${ownerSql})`,
    'user',
    { filterSql: ownerSql },
  );
}

function team(): BuilderField {
  return field('team', 'Team', 'tu.name', 'text');
}

const LAST_ACTIVITY = `(SELECT max(substr(la.occurred_at, 1, 10)) FROM activities la
  JOIN activity_links ll ON ll.activity_id = la.id
  WHERE ll.deal_id = d.id AND la.hidden_at IS NULL AND ${happenedSql('la')}
    AND {visible:activities:la})`;

/** The deal's earliest open task, as one column of it. */
function nextTask(column: string): string {
  return `(SELECT ${column} FROM tasks t WHERE t.deal_id = d.id AND t.status = 'open'
    AND {visible:tasks:t} ORDER BY t.due_on IS NULL, t.due_on, t.id LIMIT 1)`;
}

const DEALS: BuilderObject = {
  key: 'deals',
  label: 'Deals',
  from: `deals d JOIN companies c ON c.id = d.company_id JOIN pipelines p ON p.id = d.pipeline_id
    JOIN pipeline_stages s ON s.id = d.stage_id LEFT JOIN referral_sources r ON r.id = d.referral_source_id
    LEFT JOIN users ou ON ou.id = d.owner_id LEFT JOIN units tu ON tu.id = d.unit_id`,
  scoped: ['deals', 'd'],
  idSql: 'd.id',
  link: { path: dealPath, nameField: 'name' },
  links: [{ field: 'company', idSql: 'c.id', path: companyPath }],
  fields: [
    field('name', 'Deal', 'd.name', 'text'),
    field('company', 'Company', 'c.legal_name', 'text'),
    field('pipeline', 'Pipeline', 'p.name', 'text'),
    field('stage', 'Stage', 's.name', 'text'),
    field('status', 'Status', 'd.status', 'vocab', {
      vocab: [
        ['open', 'Open'],
        ['won', 'Won'],
        ['lost', 'Lost'],
      ],
    }),
    field('product', 'Product', 'd.product', 'vocab', { vocab: PRODUCTS }),
    field(
      'product_family',
      'Product family',
      '(SELECT pr.family FROM products pr WHERE pr.key = d.product)',
      'vocab',
      { vocab: PRODUCT_FAMILIES },
    ),
    field('requested', 'Requested amount', 'd.requested_amount_cents', 'money'),
    field('amount', 'Amount', 'd.amount_cents', 'money'),
    field('closed_amount', 'Closed amount', 'd.closed_amount_cents', 'money'),
    field('probability', 'Probability', 'd.probability_bps', 'bps'),
    field(
      'weighted',
      'Weighted amount',
      'CASE WHEN d.amount_cents IS NULL THEN NULL ELSE CAST(ROUND(d.amount_cents * d.probability_bps / 10000.0) AS INTEGER) END',
      'money',
    ),
    field(
      'days_in_stage',
      'Days in stage',
      'max(0, CAST(julianday({today}) - julianday(substr(d.stage_entered_at, 1, 10)) AS INTEGER))',
      'number',
    ),
    field('last_activity', 'Last activity', LAST_ACTIVITY, 'date'),
    field('next_task', 'Next task', nextTask('t.title'), 'text'),
    field('next_task_due', 'Next task due', nextTask('t.due_on'), 'date'),
    field('expected_close', 'Expected close', 'd.expected_close_on', 'date'),
    field('closed_on', 'Closed on', 'd.closed_on', 'date'),
    field('created', 'Created', 'substr(d.created_at, 1, 10)', 'date'),
    field('lost_reason', 'Lost reason', 'd.lost_reason', 'vocab', { vocab: LOST_REASONS }),
    field('lost_to', 'Lost to', 'd.lost_competitor', 'vocab', { vocab: COMPETITORS }),
    owner('d.owner_id'),
    relationshipManager('c.owner_id'),
    team(),
    field('referral_source', 'Referral source', 'r.name', 'text'),
    field('referral_kind', 'Referral source kind', 'r.kind', 'vocab', { vocab: REFERRAL_KINDS }),
    field('referred_on', 'Referred on', 'd.referred_on', 'date'),
    field('rate', 'Rate', 'd.rate_bps', 'bps'),
    field('term_months', 'Term (months)', 'd.term_months', 'number'),
    field('amortization_months', 'Amortization (months)', 'd.amortization_months', 'number'),
    field('purpose', 'Purpose', 'd.purpose', 'text'),
    field('collateral', 'Collateral', 'd.collateral', 'text'),
    field('property_address', 'Property address', 'd.property_address', 'text'),
    field('next_step', 'Next step', 'd.next_step', 'text'),
    field('next_step_on', 'Next step on', 'd.next_step_on', 'date'),
  ],
};

const COMPANIES: BuilderObject = {
  key: 'companies',
  label: 'Companies',
  from: `companies c LEFT JOIN users ou ON ou.id = c.owner_id LEFT JOIN branches b ON b.id = c.branch_id
    LEFT JOIN referral_sources r ON r.id = c.first_referral_source_id`,
  where: 'c.archived_at IS NULL',
  idSql: 'c.id',
  link: { path: companyPath, nameField: 'name' },
  fields: [
    field('name', 'Legal name', 'c.legal_name', 'text'),
    field('dba', 'Doing business as', 'c.dba_name', 'text'),
    field('entity_type', 'Entity type', 'c.entity_type', 'vocab', { vocab: ENTITY_TYPES }),
    field('naics', 'NAICS code', 'c.naics_code', 'text'),
    field('industry', 'Industry', 'c.industry', 'text'),
    field('revenue', 'Annual revenue', 'c.annual_revenue_cents', 'money'),
    field('employees', 'Employees', 'c.employee_count', 'number'),
    field('city', 'City', 'c.city', 'text'),
    field('state', 'State', 'c.state', 'text'),
    field('lifecycle', 'Lifecycle', 'c.lifecycle', 'vocab', { vocab: LIFECYCLE_STAGES }),
    owner('c.owner_id'),
    relationshipManager('c.owner_id'),
    field('branch', 'Branch', 'b.name', 'text'),
    field('first_referral', 'First referral source', 'r.name', 'text'),
    field('created', 'Created', 'substr(c.created_at, 1, 10)', 'date'),
  ],
};

const CONTACTS: BuilderObject = {
  key: 'contacts',
  label: 'Contacts',
  from: 'contacts k LEFT JOIN users ou ON ou.id = k.owner_id',
  where: 'k.archived_at IS NULL',
  idSql: 'k.id',
  link: { path: contactPath, nameField: 'name' },
  fields: [
    field('name', 'Name', 'k.display_name', 'text'),
    field('title', 'Title', 'k.title', 'text'),
    field('lifecycle', 'Lifecycle', 'k.lifecycle', 'vocab', { vocab: LIFECYCLE_STAGES }),
    owner('k.owner_id'),
    field('created', 'Created', 'substr(k.created_at, 1, 10)', 'date'),
  ],
};

const LOANS: BuilderObject = {
  key: 'loans',
  label: 'Loans',
  from: `loans l LEFT JOIN companies c ON c.id = l.borrower_company_id LEFT JOIN deals d ON d.id = l.deal_id AND {visible:deals:d}
    LEFT JOIN referral_sources r ON r.id = d.referral_source_id LEFT JOIN users ou ON ou.id = l.officer_id
    LEFT JOIN units tu ON tu.id = l.unit_id`,
  scoped: ['loans', 'l'],
  idSql: 'l.id',
  link: { path: loanPath, nameField: 'loan_number' },
  links: [{ field: 'borrower', idSql: 'c.id', path: companyPath }],
  fields: [
    field('loan_number', 'Loan number', 'l.loan_number', 'text'),
    field('borrower', 'Borrower', 'c.legal_name', 'text'),
    field('product', 'Product', 'l.product', 'vocab', { vocab: PRODUCTS }),
    field('status', 'Status', 'l.status', 'vocab', { vocab: LOAN_STATUSES }),
    field('original', 'Original amount', 'l.original_amount_cents', 'money'),
    field('balance', 'Current balance', 'l.current_balance_cents', 'money'),
    field('balance_as_of', 'Balance as of', 'l.balance_as_of', 'date'),
    field('rate', 'Rate', 'l.rate_bps', 'bps'),
    field('guaranty', 'SBA guaranty', 'l.sba_guaranty_bps', 'bps'),
    field('frequency', 'Payment frequency', 'l.payment_frequency', 'vocab', {
      vocab: PAYMENT_FREQUENCIES,
    }),
    field('originated', 'Originated', 'l.originated_on', 'date'),
    field('maturity', 'Maturity', 'l.maturity_on', 'date'),
    field('next_review', 'Next review', 'l.next_review_on', 'date'),
    owner('l.officer_id', 'Officer'),
    relationshipManager('c.owner_id'),
    team(),
    field('deal', 'Deal', 'd.name', 'text'),
    field('referral_source', 'Referral source', 'r.name', 'text'),
  ],
};

const MEMBERSHIPS: BuilderObject = {
  key: 'memberships',
  label: 'Memberships',
  from: `memberships m LEFT JOIN companies c ON c.id = m.company_id LEFT JOIN contacts k ON k.id = m.contact_id
    LEFT JOIN branches b ON b.id = m.branch_id`,
  idSql: 'm.id',
  where: 'm.archived_at IS NULL',
  link: { path: memberPath, nameField: 'member_number' },
  links: [{ field: 'company', idSql: 'c.id', path: companyPath }],
  fields: [
    field('member_number', 'Member number', 'm.member_number', 'text'),
    field('company', 'Company', 'c.legal_name', 'text'),
    field('contact', 'Contact', 'k.display_name', 'text'),
    field('opened_on', 'Opened on', 'm.opened_on', 'date'),
    field('closed_on', 'Closed on', 'm.closed_on', 'date'),
    field('branch', 'Branch', 'b.name', 'text'),
  ],
};

function linkedNames(column: string, table: string, nameSql: string): string {
  const hidden = table === 'deals' ? ' AND {visible:deals:x}' : '';
  return `(SELECT group_concat(x.${nameSql}, '; ') FROM activity_links al
    JOIN ${table} x ON x.id = al.${column}${hidden} WHERE al.activity_id = a.id AND {visible:activity_links:al})`;
}

/** Activities expose kind, time, origin and linked record names only: never a subject or body. */
const ACTIVITIES: BuilderObject = {
  key: 'activities',
  label: 'Activities',
  from: 'activities a LEFT JOIN users ou ON ou.id = a.created_by LEFT JOIN units tu ON tu.id = a.unit_id',
  scoped: ['activities', 'a'],
  where: 'a.hidden_at IS NULL',
  idSql: 'a.id',
  fields: [
    field('kind', 'Kind', 'a.kind', 'vocab', { vocab: ACTIVITY_KINDS }),
    field('occurred', 'Date', 'substr(a.occurred_at, 1, 10)', 'date'),
    field('origin', 'Origin', 'a.origin', 'vocab', { vocab: ACTIVITY_ORIGINS }),
    field('direction', 'Direction', 'a.direction', 'vocab', { vocab: ACTIVITY_DIRECTIONS }),
    field('call_outcome', 'Call outcome', 'a.call_outcome', 'vocab', { vocab: CALL_OUTCOMES }),
    field('minutes', 'Minutes', 'a.duration_minutes', 'number'),
    owner('a.created_by', 'Logged by'),
    team(),
    field('company', 'Companies', linkedNames('company_id', 'companies', 'legal_name'), 'text'),
    field('contact', 'Contacts', linkedNames('contact_id', 'contacts', 'display_name'), 'text'),
    field('deal', 'Deals', linkedNames('deal_id', 'deals', 'name'), 'text'),
  ],
};

const TASKS: BuilderObject = {
  key: 'tasks',
  label: 'Tasks',
  from: `tasks t LEFT JOIN users ou ON ou.id = t.owner_id LEFT JOIN companies c ON c.id = t.company_id
    LEFT JOIN deals d ON d.id = t.deal_id AND {visible:deals:d} LEFT JOIN units tu ON tu.id = t.unit_id`,
  scoped: ['tasks', 't'],
  idSql: 't.id',
  link: { path: taskPath, nameField: 'title' },
  links: [{ field: 'company', idSql: 'c.id', path: companyPath }],
  fields: [
    field('title', 'Title', 't.title', 'text'),
    field('type', 'Type', 't.type', 'vocab', { vocab: TASK_TYPES }),
    field('priority', 'Priority', 't.priority', 'vocab', { vocab: TASK_PRIORITIES }),
    field('status', 'Status', 't.status', 'vocab', { vocab: TASK_STATUSES }),
    owner('t.owner_id'),
    team(),
    field('due_on', 'Due', 't.due_on', 'date'),
    field('completed', 'Completed', 'substr(t.completed_at, 1, 10)', 'date'),
    field('company', 'Company', 'c.legal_name', 'text'),
    field('deal', 'Deal', 'd.name', 'text'),
  ],
};

const REFERRAL_SOURCES: BuilderObject = {
  key: 'referral_sources',
  label: 'Referral sources',
  from: `referral_sources r LEFT JOIN users ou ON ou.id = r.owner_id
    LEFT JOIN companies c ON c.id = r.company_id`,
  idSql: 'r.id',
  link: { path: referralSourcePath, nameField: 'name' },
  links: [{ field: 'company', idSql: 'c.id', path: companyPath }],
  fields: [
    field('name', 'Name', 'r.name', 'text'),
    field('kind', 'Kind', 'r.kind', 'vocab', { vocab: REFERRAL_KINDS }),
    field('active', 'Active', "CASE r.active WHEN 1 THEN 'Yes' ELSE 'No' END", 'text'),
    owner('r.owner_id'),
    field('company', 'Company', 'c.legal_name', 'text'),
    field(
      'deals',
      'Deals referred',
      '(SELECT count(*) FROM deals rd WHERE rd.referral_source_id = r.id AND {visible:deals:rd})',
      'number',
    ),
    field('created', 'Created', 'substr(r.created_at, 1, 10)', 'date'),
  ],
};

export const BUILDER_OBJECTS: readonly BuilderObject[] = [
  DEALS,
  COMPANIES,
  CONTACTS,
  LOANS,
  MEMBERSHIPS,
  ACTIVITIES,
  TASKS,
  REFERRAL_SOURCES,
];

export function builderObject(key: string): BuilderObject | undefined {
  return BUILDER_OBJECTS.find((object) => object.key === key);
}

export function builderField(object: BuilderObject, key: string): BuilderField | undefined {
  return object.fields.find((item) => item.key === key);
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function fill(text: string, sight: Sight, today: string): string {
  if (!ISO_DAY.test(today)) {
    throw new Error(`Not a date: ${today}`);
  }
  return text
    .replaceAll(VISIBLE_TOKEN, (_match, table: string, alias: string) =>
      visibleSql(sight, table, alias),
    )
    .replaceAll('{today}', `'${today}'`);
}

/** The object with every `{visible:...}` token written out for this viewer's sight. */
export function bindSight(object: BuilderObject, sight: Sight, today: string): BuilderObject {
  return {
    ...object,
    from: fill(object.from, sight, today),
    fields: object.fields.map((item) => ({
      ...item,
      sql: fill(item.sql, sight, today),
      filterSql: item.filterSql === undefined ? undefined : fill(item.filterSql, sight, today),
    })),
  };
}

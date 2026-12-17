import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { AppError } from '../../errors.ts';
import { configuredToday } from '../../dates.ts';
import { REFERRAL_KINDS, labelOf } from '../../domain/vocab.ts';
import { formatWholeDollars } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath, referralSourcePath } from '../paths.ts';
import {
  NO_METRICS,
  findSource,
  lastContactBySource,
  metricsBySource,
  windowStart,
} from './referral-data.ts';
import type { Metrics, SourceRow } from './referral-data.ts';
import { statusPill } from './deals.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { customDetailsCard, newRecordInputs } from './custom-details.ts';
import {
  addDetails,
  breadcrumb,
  cancelLink,
  recordColumns,
  recordHeader,
  recordTitle,
  summaryList,
} from './record-layout.ts';
import {
  companyOptions,
  contactOptions,
  postForm,
  selectField,
  table,
  textAreaField,
  textField,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';
import { seenUserOptionsFor } from './user-pickers.ts';
import { referralSourcePanels } from './panels.ts';
import { drawSlots, layoutSections } from './record-sections.ts';
import { dayTag } from './when.ts';
import { linkedToValue, referralBar, referralPeopleCard } from './referral-people.ts';
import { referralSourceLoansPanel } from './loan-panels.ts';

function kindOptions(source: Partial<SourceRow>): Option[] {
  return source.system_key
    ? [[source.kind ?? '', labelOf(REFERRAL_KINDS, source.kind ?? null)]]
    : vocabOptions(REFERRAL_KINDS, source.kind);
}

function sourceFields(db: DatabaseSync, source: Partial<SourceRow>, actor: Actor): SafeHtml[] {
  const owner = source.id ? (source.owner_id ?? '') : actor.id;
  return [
    selectField('Kind', 'kind', kindOptions(source), source.kind ?? 'cpa'),
    textField('Name (default: the linked record)', 'name', source.name ?? '', { max: 200 }),
    selectField('Contact', 'contactId', contactOptions(db), source.contact_id ?? '', 'None'),
    selectField('Company', 'companyId', companyOptions(db), source.company_id ?? '', 'None'),
    selectField('User', 'userId', userOptions(db), source.user_id ?? '', 'None'),
    selectField('Owner', 'ownerId', seenUserOptionsFor(db, actor), owner, 'Unassigned'),
    textAreaField('Notes', 'notes', source.notes ?? '', 2000),
  ];
}

export function newReferralSourcePage(db: DatabaseSync, actor: Actor): SafeHtml {
  const fields = [...sourceFields(db, {}, actor), ...newRecordInputs(db, 'referral_source')];
  const form = postForm('/referral-sources', 'Create source', fields, undefined, {
    extraButton: cancelLink('/referral-sources'),
  });
  return layout(
    'New referral source',
    html`${breadcrumb('Referral sources', '/referral-sources', 'New source')}
    ${pageHeader('New referral source')} ${card('Source', form)}`,
  );
}

/** A count of loans booked links to the list of them further down the page. */
function loansBookedCell(count: number): SafeHtml | number {
  return count > 0 ? html`<a href="#loans-booked">${count}</a>` : count;
}

function metricsRows(all: Metrics, recent: Metrics): SafeHtml[] {
  const line = (label: string, pick: (metrics: Metrics) => string | number | SafeHtml) =>
    html`<tr>
      <td>${label}</td>
      <td>${pick(all)}</td>
      <td>${pick(recent)}</td>
    </tr>`;
  return [
    line('Deals referred', (metrics) => metrics.referred),
    line('Deals won', (metrics) => metrics.won),
    line('Won amount', (metrics) => formatWholeDollars(metrics.wonCents)),
    line('Loans booked', (metrics) => loansBookedCell(metrics.loans)),
    line('Loan original amount', (metrics) => formatWholeDollars(metrics.loanCents)),
  ];
}

type ReferredDeal = {
  id: string;
  name: string;
  company_id: string;
  legal_name: string;
  status: string;
  amount: number | null;
};

function dealsCard(db: DatabaseSync, sight: Sight, sourceId: string): SafeHtml {
  const deals = db
    .prepare(
      `SELECT d.id, d.name, d.company_id, c.legal_name, d.status,
              CASE WHEN d.status = 'won' THEN d.closed_amount_cents ELSE d.amount_cents END AS amount
       FROM deals d JOIN companies c ON c.id = d.company_id
       WHERE d.referral_source_id = ? AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY coalesce(d.referred_on, substr(d.created_at, 1, 10)) DESC, d.id`,
    )
    .all(sourceId) as ReferredDeal[];
  const rows = deals.map(
    (deal) =>
      html`<tr>
        <td><a href="${dealPath(deal.id)}">${deal.name}</a></td>
        <td><a href="${companyPath(deal.company_id)}">${deal.legal_name}</a></td>
        <td>${statusPill(deal.status)}</td>
        <td>${deal.amount === null ? '' : formatWholeDollars(deal.amount)}</td>
      </tr>`,
  );
  return card(
    'Deals referred',
    table(['Deal', 'Company', 'Status', 'Amount'], rows, 'No deals referred yet.', [4]),
  );
}

function companiesCard(db: DatabaseSync, sourceId: string): SafeHtml {
  const companies = db
    .prepare(
      `SELECT id, legal_name FROM companies WHERE first_referral_source_id = ?
       ORDER BY legal_name COLLATE NOCASE, id`,
    )
    .all(sourceId) as Array<{ id: string; legal_name: string }>;
  const rows = companies.map(
    (company) =>
      html`<tr>
        <td><a href="${companyPath(company.id)}">${company.legal_name}</a></td>
      </tr>`,
  );
  return card('Companies first referred', table(['Company'], rows, 'No companies yet.'));
}

function lastContacted(db: DatabaseSync, sight: Sight, id: string): SafeHtml | string {
  const last = lastContactBySource(db, sight).get(id);
  return last ? dayTag(last) : 'Never';
}

function summaryCard(db: DatabaseSync, sight: Sight, source: SourceRow): SafeHtml {
  const recent =
    metricsBySource(db, sight, windowStart(configuredToday())).get(source.id) ?? NO_METRICS;
  const all = metricsBySource(db, sight, '0000-01-01').get(source.id) ?? NO_METRICS;
  return card(
    'Summary',
    html`${summaryList([
      { label: 'Kind', value: labelOf(REFERRAL_KINDS, source.kind) },
      { label: 'Linked to', value: linkedToValue(source) },
      { label: 'Owner', value: source.owner_name ?? 'Unassigned' },
      { label: 'Last contacted', value: lastContacted(db, sight, source.id) },
      { label: 'Notes', value: source.notes ?? '' },
    ])}
    ${table(['', 'All time', 'Last 12 months'], metricsRows(all, recent), '', [2, 3])}`,
  );
}

function managePanel(db: DatabaseSync, actor: Actor, source: SourceRow): SafeHtml {
  if (actor.role === 'analyst') {
    return html``;
  }
  const base = referralSourcePath(source.id);
  const edit = addDetails({
    id: 'edit',
    summary: 'Edit source',
    formAction: `${base}/update`,
    body: postForm(`${base}/update`, 'Save', sourceFields(db, source, actor), source.version),
  });
  const toggle = source.active
    ? source.system_key
      ? html`<p class="sub">Built-in source: it stays active.</p>`
      : postForm(`${base}/deactivate`, 'Deactivate', [], source.version)
    : postForm(`${base}/activate`, 'Activate', [], source.version);
  return card('Manage', html`${edit}${toggle}`);
}

function sidePanel(db: DatabaseSync, actor: Actor, source: SourceRow): SafeHtml {
  return html`${managePanel(db, actor, source)}${customDetailsCard(db, actor, 'referral_source', source.id)}`;
}

function loansBookedCard(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const loans = referralSourceLoansPanel(db, actor, id);
  return loans ? html`<div id="loans-booked">${loans}</div>` : html``;
}

export function referralSourcePage(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const source = findSource(db, id);
  if (!source) {
    throw new AppError(404, 'Referral source not found');
  }
  const sight = sightOf(db, actor);
  const badge = source.active ? undefined : pill('Inactive', 'warn');
  const slots = drawSlots(db, actor, id, {}, referralSourcePanels);
  const { nav, body } = layoutSections(slots, {});
  return layout(
    recordTitle('Referral source', source.name),
    html`${recordHeader({
      collection: { label: 'Referral sources', href: '/referral-sources' },
      title: source.name,
      subtitle: labelOf(REFERRAL_KINDS, source.kind),
      badge,
      symbol: 'handshake',
    })}
    ${referralBar(db, actor, source)} ${nav}
    ${recordColumns(
      [
        summaryCard(db, sight, source),
        referralPeopleCard(db, source, actor.role !== 'analyst'),
        ...body,
        dealsCard(db, sight, id),
        loansBookedCard(db, actor, id),
        companiesCard(db, id),
      ],
      sidePanel(db, actor, source),
    )}`,
  );
}

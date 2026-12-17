import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { categoriesOf } from '../../commands/vendors.ts';
import { configuredToday } from '../../dates.ts';
import { VENDOR_STATUSES } from '../../domain/vendors.ts';
import { VENDOR_CATEGORIES, labelOf } from '../../domain/vocab.ts';
import { formatWholeDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { card, pill } from './layout-widgets.ts';
import { addDetails, emptyRow, longDate } from './record-layout.ts';
import { dateField, postForm, selectField, table, textAreaField, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';
import { engagementsOfVendor } from './vendor-data.ts';
import { daysText, feeText, onTimeText, scorecardOf } from './vendor-scorecard.ts';
import type { Engagement } from './vendor-data.ts';
import { categoryNames, vendorStatusPill } from './vendor-widgets.ts';
import { dateTag } from './when.ts';

type VendorRecord = {
  id: string;
  version: number;
  status: string;
  review_on: string | null;
  notes: string | null;
};

const STATUS_OPTIONS: Option[] = VENDOR_STATUSES.map(([key, label]) => [key, label] as const);

/** Active categories, plus any the vendor already holds that were archived since. */
function categoryOptions(held: string[]): Option[] {
  const options = vocabOptions(VENDOR_CATEGORIES);
  const missing = held.filter((key) => !options.some(([value]) => value === key));
  return [...options, ...missing.map((key) => [key, labelOf(VENDOR_CATEGORIES, key)] as const)];
}

function engagementRow(entry: Engagement): SafeHtml {
  return html`<tr>
    <td><a href="${dealPath(entry.deal_id)}">${entry.deal_name}</a></td>
    <td>${labelOf(VENDOR_CATEGORIES, entry.category)}</td>
    <td>${dateTag(entry.ordered_on)}</td>
    <td>${entry.received_on ? longDate(entry.received_on) : entry.status}</td>
    <td>${entry.fee_cents === null ? '' : formatWholeDollars(entry.fee_cents)}</td>
  </tr>`;
}

function editForms(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
  vendor: VendorRecord,
  held: string[],
): SafeHtml {
  const base = companyPath(companyId, '/vendor');
  const details = addDetails({
    id: 'vendor-details',
    summary: 'Edit categories and notes',
    formAction: `${base}/update`,
    body: postForm(
      `${base}/update`,
      'Save',
      [
        selectField('Categories', 'categories', categoryOptions(held), held, undefined, true),
        textAreaField('Notes', 'notes', vendor.notes ?? ''),
      ],
      vendor.version,
    ),
  });
  const status =
    actor.role === 'admin' || actor.role === 'manager'
      ? addDetails({
          id: 'vendor-status',
          summary: 'Change status or review date',
          formAction: `${base}/status`,
          body: postForm(
            `${base}/status`,
            'Save status',
            [
              selectField('Status', 'status', STATUS_OPTIONS, vendor.status),
              dateField('Review date', 'reviewOn', vendor.review_on ?? ''),
            ],
            vendor.version,
          ),
        })
      : '';
  return html`${details}${status}`;
}

function summary(vendor: VendorRecord, held: string[], today: string): SafeHtml {
  const due = vendor.review_on !== null && vendor.review_on <= today;
  const review = vendor.review_on
    ? html`<p>Review by ${longDate(vendor.review_on)} ${due ? pill('Review due', 'warn') : ''}</p>`
    : '';
  const notes = vendor.notes ? html`<p>${vendor.notes}</p>` : '';
  return html`<p>${vendorStatusPill(vendor.status)} ${categoryNames(held.join(','))}</p>
    ${review}${notes}`;
}

function markForm(companyId: string): SafeHtml {
  const action = companyPath(companyId, '/vendor');
  return addDetails({
    id: 'mark-vendor',
    summary: 'Mark as a vendor',
    formAction: action,
    body: postForm(action, 'Mark as vendor', [
      selectField('Categories', 'categories', vocabOptions(VENDOR_CATEGORIES), [], undefined, true),
      selectField('Status', 'status', STATUS_OPTIONS, 'approved'),
      dateField('Review date', 'reviewOn', ''),
      textAreaField('Notes', 'notes', ''),
    ]),
  });
}

/** The company's vendor standing, its deals and average turnaround; managers mark a company a vendor. */
export function companyVendorPanel(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
): SafeHtml | '' {
  const vendor = db.prepare('SELECT * FROM vendors WHERE company_id = ?').get(companyId) as
    VendorRecord | undefined;
  const canMark = actor.role === 'admin' || actor.role === 'manager';
  if (!vendor) {
    return canMark ? emptyRow('Not a vendor', markForm(companyId)) : '';
  }
  const sight = sightOf(db, actor);
  const held = categoriesOf(db, vendor.id);
  const score = scorecardOf(db, sight, configuredToday(), vendor.id);
  const stats = html`<p class="sub">Last 12 months</p>
    <p>
      ${score.engagements} engagements · received on time ${onTimeText(score)} · average turnaround
      ${daysText(score.averageDays)} · median ${daysText(score.medianDays)} · average fee
      ${feeText(score.averageFeeCents)} · ${score.cancelled} cancelled
    </p>`;
  const rows = engagementsOfVendor(db, sight, vendor.id).map(engagementRow);
  const worked = table(
    ['Deal', 'Category', 'Ordered', 'Received', 'Fee'],
    rows,
    'No deals yet.',
    [5],
  );
  const forms = actor.role === 'analyst' ? '' : editForms(db, actor, companyId, vendor, held);
  return card('Vendor', html`${summary(vendor, held, configuredToday())}${stats}${worked}${forms}`);
}

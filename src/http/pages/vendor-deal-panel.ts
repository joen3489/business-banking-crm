import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { configuredToday } from '../../dates.ts';
import { overdueCutoff } from '../../domain/vendors.ts';
import { VENDOR_CATEGORIES, labelOf } from '../../domain/vocab.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, dealPath } from '../paths.ts';
import { card, pill } from './layout-widgets.ts';
import { addDetails, emptyRow, longDate } from './record-layout.ts';
import { contactOptions, dateField, moneyField, postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';
import { eligibleVendors, engagementsOfDeal } from './vendor-data.ts';
import type { Engagement } from './vendor-data.ts';

/** One option per vendor and category, so choosing an option chooses both. */
function vendorChoices(db: DatabaseSync): Option[] {
  return eligibleVendors(db).map((vendor) => {
    const watch = vendor.status === 'on_watch' ? ' (on watch: check the vendor notes)' : '';
    const text = `${labelOf(VENDOR_CATEGORIES, vendor.category)}: ${vendor.name}${watch}`;
    return [`${vendor.id}:${vendor.category}`, text] as const;
  });
}

function addForm(db: DatabaseSync, dealId: string): SafeHtml {
  const action = dealPath(dealId, '/vendors');
  return addDetails({
    id: 'add-vendor',
    summary: 'Add a vendor',
    formAction: action,
    body: postForm(action, 'Add vendor', [
      selectField('Vendor', 'vendorChoice', vendorChoices(db), '', 'Choose a vendor'),
      selectField('Contact at the vendor', 'contactId', contactOptions(db), '', 'None'),
      dateField('Ordered on', 'orderedOn', configuredToday(), true),
      moneyField('Fee', 'feeDollars', null),
    ]),
  });
}

function statusCell(entry: Engagement, today: string): SafeHtml {
  const late = entry.status === 'ordered' && entry.ordered_on < overdueCutoff(today);
  return html`${entry.status} ${late ? pill('Overdue', 'bad') : ''}`;
}

function actions(entry: Engagement, dealId: string, today: string): SafeHtml | '' {
  if (entry.status !== 'ordered') {
    return '';
  }
  const base = dealPath(dealId, `/vendors/${entry.id}`);
  const receive = postForm(
    `${base}/receive`,
    'Mark received',
    [dateField('Received on', 'receivedOn', today, true), moneyField('Fee', 'feeDollars', null)],
    entry.version,
  );
  const cancel = postForm(`${base}/cancel`, 'Cancel order', [], entry.version, {
    variant: 'danger',
  });
  return html`<details class="add">
    <summary>Update</summary>
    ${receive}${cancel}
  </details>`;
}

function entryItem(entry: Engagement, dealId: string, today: string, writable: boolean): SafeHtml {
  const watch = entry.vendor_status === 'on_watch' ? pill('On watch', 'warn') : '';
  const contact = entry.contact_id
    ? html` · <a href="${contactPath(entry.contact_id)}">${entry.contact_name}</a>`
    : '';
  const received = entry.received_on ? ` · received ${longDate(entry.received_on)}` : '';
  const fee = entry.fee_cents === null ? '' : ` · ${formatCents(entry.fee_cents)}`;
  return html`<li class="deal-person">
    ${labelOf(VENDOR_CATEGORIES, entry.category)}:
    <a href="${companyPath(entry.vendor_company_id)}">${entry.vendor_name}</a> ${watch}${contact}
    <div class="sub">
      Ordered ${longDate(entry.ordered_on)}${received}${fee} · ${statusCell(entry, today)}
    </div>
    ${writable ? actions(entry, dealId, today) : ''}
  </li>`;
}

/** Vendors engaged on a deal, with the form to add one (approved and on-watch vendors only). */
export function dealVendorsPanel(db: DatabaseSync, actor: Actor, dealId: string): SafeHtml | '' {
  if (!db.prepare('SELECT 1 FROM deals WHERE id = ?').get(dealId)) {
    return '';
  }
  const writable = actor.role !== 'analyst';
  const add = writable ? addForm(db, dealId) : '';
  const entries = engagementsOfDeal(db, dealId);
  if (entries.length === 0) {
    return emptyRow('No vendors engaged', add);
  }
  const today = configuredToday();
  const items = entries.map((entry) => entryItem(entry, dealId, today, writable));
  return card(
    'Vendors',
    html`<ul class="deal-people">
        ${items}
      </ul>
      ${add}`,
  );
}

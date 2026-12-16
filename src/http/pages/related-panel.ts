import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { formatCents } from '../../money.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { canWrite } from './directory-widgets.ts';
import { card } from './layout-widgets.ts';
import { householdFigures, relatedCompanies, totalOf } from './related-data.ts';
import type { Figures, RelatedCompany } from './related-data.ts';
import { addDetails, emptyRow, recordIdentity, subline } from './record-layout.ts';
import { companyOptions, postForm, selectField, table, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

registerSavedNotice('related', () => html`<p class="notice" role="status">Saved.</p>`);
registerSavedNotice('unrelated', () => html`<p class="notice" role="status">Link removed.</p>`);

const KIND_LABELS: Record<string, string> = {
  parent: 'Parent company',
  subsidiary: 'Subsidiary',
  affiliate: 'Affiliate',
  common_owner: 'Common owner',
  other: 'Other',
};

/** What a banker picks, said about the other company; the route turns it into a kind and a parent. */
export const RELATION_CHOICES: Option[] = [
  ['affiliate', 'Affiliate'],
  ['subsidiary', 'Subsidiary of this company'],
  ['parent', 'Parent company of this one'],
  ['common_owner', 'Common owner'],
  ['other', 'Other'],
];

const RELATED_PATH = '/related';

/** "Deposits $1,000.00, loans $2,000.00", or a plain line when nothing is on file. */
export function figuresLine(figures: Figures): string {
  if (totalOf(figures) === 0) {
    return 'No balances on file';
  }
  return `Deposits ${formatCents(figures.depositsCents)}, loans ${formatCents(figures.loansCents)}`;
}

/** The relationship total with its parts under it. */
export function totalCell(figures: Figures): SafeHtml {
  return html`${totalOf(figures) === 0 ? '' : formatCents(totalOf(figures))}${subline(figuresLine(figures))}`;
}

/** How a related company stands to this one, in plain words. */
export function kindCell(row: RelatedCompany): string {
  return row.kind === 'same_owner'
    ? `Same owner: ${row.owners.join(', ')}`
    : (KIND_LABELS[row.kind] ?? row.kind);
}

function editForm(base: string, row: RelatedCompany): SafeHtml {
  const fields = [
    selectField('Relationship', 'relation', RELATION_CHOICES, row.kind),
    textField('Note', 'note', row.note, { max: 300 }),
  ];
  const version = row.version ?? undefined;
  const link = `${base}/${encodeURIComponent(row.linkId ?? '')}`;
  return html`<details class="inline-edit">
    <summary>Edit</summary>
    ${postForm(`${link}/update`, 'Save', fields, version)}
    ${postForm(`${link}/remove`, 'Remove link', [], version)}
  </details>`;
}

function relatedRow(base: string, row: RelatedCompany, writable: boolean): SafeHtml {
  const archived = row.archived ? ' (archived)' : '';
  const actions = row.linkId ? editForm(base, row) : '';
  return html`<tr>
    <td>${recordIdentity(companyPath(row.companyId), `${row.name}${archived}`, row.note ?? '')}</td>
    <td>${kindCell(row)}</td>
    <td>${totalCell(row.figures)}</td>
    ${writable ? html`<td>${actions}</td>` : ''}
  </tr>`;
}

function addForm(db: DatabaseSync, base: string): SafeHtml {
  const fields = [
    selectField('Company', 'otherCompanyId', companyOptions(db), '', 'Choose a company'),
    selectField('Relationship', 'relation', RELATION_CHOICES, 'affiliate'),
    textField('Note', 'note', '', { max: 300 }),
  ];
  return addDetails({
    id: 'add-related',
    summary: 'Link a company',
    formAction: base,
    body: postForm(base, 'Link company', fields),
  });
}

function householdLine(count: number, total: Figures): SafeHtml {
  const others = count === 1 ? '1 related company' : `${count} related companies`;
  return html`<p class="household">
    <strong>Household total ${formatCents(totalOf(total))}</strong>
    <span class="muted">this company and ${others}. ${figuresLine(total)}.</span>
  </p>`;
}

/** Companies tied to this one by a link or a shared owner, each with what the viewer may see of its book. */
export function companyRelatedPanel(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
): SafeHtml | '' {
  const writable = canWrite(actor);
  const sight = sightOf(db, actor);
  const related = relatedCompanies(db, sight, companyId);
  const base = companyPath(companyId, RELATED_PATH);
  const add = writable ? addForm(db, base) : '';
  if (related.length === 0) {
    return writable ? emptyRow('No related companies', add) : '';
  }
  const headers = ['Company', 'How related', 'Relationship total'];
  const rows = related.map((row) => relatedRow(base, row, writable));
  const grid = table(writable ? [...headers, ''] : headers, rows, '', [3]);
  const total = householdFigures(db, sight, companyId, related);
  return card('Related companies', html`${grid}${householdLine(related.length, total)}${add}`);
}

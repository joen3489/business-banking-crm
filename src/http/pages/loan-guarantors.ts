import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, loanPath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import {
  companyOptions,
  contactOptions,
  moneyField,
  postForm,
  selectField,
  table,
} from './widgets.ts';

type GuarantorRow = {
  id: string;
  version: number;
  contact_id: string | null;
  company_id: string | null;
  name: string;
  guarantee: string;
  limit_cents: number | null;
};

function guarantorRows(db: DatabaseSync, loanId: string): GuarantorRow[] {
  return db
    .prepare(
      `SELECT ${SIGHT_CHECKED} g.id, g.version, g.contact_id, g.company_id, g.guarantee, g.limit_cents,
              COALESCE(c.display_name, co.legal_name) AS name
       FROM loan_guarantors g
       LEFT JOIN contacts c ON c.id = g.contact_id
       LEFT JOIN companies co ON co.id = g.company_id
       WHERE g.loan_id = ? ORDER BY name COLLATE NOCASE, g.id`,
    )
    .all(loanId) as GuarantorRow[];
}

function guarantorLine(loanId: string, row: GuarantorRow, writable: boolean): SafeHtml {
  const href = row.contact_id ? contactPath(row.contact_id) : companyPath(row.company_id ?? '');
  const limit =
    row.limit_cents === null ? 'Unlimited' : `Limited to ${formatCents(row.limit_cents)}`;
  const remove = postForm(
    loanPath(loanId, `/guarantors/${row.id}/remove`),
    'Remove',
    [],
    row.version,
  );
  return html`<tr>
    <td><a href="${href}">${row.name}</a></td>
    <td>${limit}</td>
    ${writable ? html`<td>${remove}</td>` : ''}
  </tr>`;
}

function addForm(db: DatabaseSync, loanId: string): SafeHtml {
  const action = loanPath(loanId, '/guarantors');
  const form = postForm(action, 'Add guarantor', [
    selectField('Contact', 'contactId', contactOptions(db), '', 'None'),
    selectField('Or company', 'companyId', companyOptions(db), '', 'None'),
    selectField(
      'Guarantee',
      'guarantee',
      [
        ['unlimited', 'Unlimited'],
        ['limited', 'Limited'],
      ],
      'unlimited',
    ),
    moneyField('Limit (limited only)', 'limitDollars', null),
  ]);
  return addDetails({
    id: 'guarantor',
    summary: 'Add a guarantor',
    formAction: action,
    body: form,
  });
}

export function guarantorsCard(db: DatabaseSync, loanId: string, writable: boolean): SafeHtml {
  const rows = guarantorRows(db, loanId).map((row) => guarantorLine(loanId, row, writable));
  const headers = writable ? ['Guarantor', 'Guarantee', ''] : ['Guarantor', 'Guarantee'];
  const body = table(headers, rows, 'No guarantors.');
  return card('Guarantors', html`${body}${writable ? addForm(db, loanId) : ''}`);
}

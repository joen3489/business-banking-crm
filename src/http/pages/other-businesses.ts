import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { COMPANY_ROLES, labelOf } from '../../domain/vocab.ts';
import { formatRate } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { currentCompany } from './contact-header.ts';
import { card } from './layout-widgets.ts';
import { otherBusinesses } from './related-data.ts';
import { totalCell } from './related-panel.ts';
import { recordIdentity } from './record-layout.ts';
import { table } from './widgets.ts';

/** The other companies a contact has a current role at, each with its relationship total. */
export function contactBusinessesPanel(
  db: DatabaseSync,
  actor: Actor,
  contactId: string,
): SafeHtml | '' {
  const current = currentCompany(db, contactId);
  const others = otherBusinesses(db, sightOf(db, actor), contactId, current?.id ?? null);
  if (others.length === 0) {
    return '';
  }
  const rows = others.map((row) => {
    const share = row.ownershipBps === null ? '' : ` (${formatRate(row.ownershipBps)})`;
    return html`<tr>
      <td>${recordIdentity(companyPath(row.companyId), row.name)}</td>
      <td>${labelOf(COMPANY_ROLES, row.role)}${share}</td>
      <td>${totalCell(row.figures)}</td>
    </tr>`;
  });
  return card('Other businesses', table(['Company', 'Role', 'Relationship total'], rows, '', [3]));
}

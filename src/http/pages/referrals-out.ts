import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { WRITERS } from '../../commands/shared.ts';
import { pipelineProducts } from '../../domain/products.ts';
import { referralOutDealSql, referralOutPipeline } from '../../domain/relationships.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import { addDetails, emptyRow } from './record-layout.ts';
import { dayTag } from './when.ts';
import { postForm, selectField, table, textAreaField, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

registerSavedNotice(
  'referred',
  () => html`<p class="notice" role="status">Saved. Referral sent and noted on the timeline.</p>`,
);
registerSavedNotice('receiver', () => html`<p class="notice" role="status">Saved.</p>`);

export const REFER_PATH = '/refer-out';
export const RECEIVER_PATH = '/referred-to';

type ReferralRow = {
  id: string;
  department: string | null;
  stage_name: string;
  referred_to: string | null;
  sender: string | null;
  created_at: string;
};

const isWriter = (actor: Actor) => (WRITERS as readonly string[]).includes(actor.role);

/** The company's referrals out the viewer sees, newest first. */
function referralsOf(db: DatabaseSync, actor: Actor, companyId: string): ReferralRow[] {
  return db
    .prepare(
      `SELECT d.id, p.label AS department, s.name AS stage_name, d.referred_to,
              u.display_name AS sender, d.created_at
       FROM deals d
       JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN products p ON p.key = d.product
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.company_id = ? AND ${referralOutDealSql('d')}
         AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}
       ORDER BY d.created_at DESC, d.id`,
    )
    .all(companyId) as ReferralRow[];
}

function peopleAt(db: DatabaseSync, companyId: string): Option[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.display_name FROM company_contacts m JOIN contacts c ON c.id = m.contact_id
       WHERE m.company_id = ? AND m.ended_on IS NULL AND c.archived_at IS NULL
       ORDER BY c.display_name COLLATE NOCASE, c.id`,
    )
    .all(companyId) as { id: string; display_name: string }[];
  return rows.map((row) => [row.id, row.display_name] as const);
}

/** "Refer to another department": department, member contact, who received it and a note. */
export function referOutForm(db: DatabaseSync, companyId: string): SafeHtml | '' {
  const pipelineId = referralOutPipeline(db);
  if (!pipelineId) {
    return '';
  }
  const action = companyPath(companyId, REFER_PATH);
  return addDetails({
    id: 'refer-out',
    summary: 'Refer to another department',
    formAction: action,
    body: postForm(action, 'Send referral', [
      selectField('Department', 'product', [...pipelineProducts(db, pipelineId)], '', 'Choose'),
      selectField(
        'Member contact',
        'contactId',
        peopleAt(db, companyId),
        '',
        'No one in particular',
      ),
      textField('Received by', 'referredTo', '', { max: 200 }),
      textAreaField('Notes', 'notes', '', 2000),
    ]),
  });
}

function referralLine(row: ReferralRow): SafeHtml {
  return html`<tr>
    <td><a href="${dealPath(row.id)}">${row.department ?? 'Referral'}</a></td>
    <td>${row.stage_name}</td>
    <td>${row.referred_to ?? ''}</td>
    <td>${row.sender ?? 'Unassigned'}</td>
    <td>${dayTag(row.created_at)}</td>
  </tr>`;
}

/** Referrals out on the company page: who was sent where, and what became of it. */
export function companyReferralsOutPanel(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
): SafeHtml {
  const rows = referralsOf(db, actor, companyId);
  const form = isWriter(actor) ? referOutForm(db, companyId) : '';
  if (rows.length === 0) {
    return emptyRow('No referrals to other departments.', form);
  }
  const list = table(
    ['Department', 'Stage', 'Received by', 'Sent by', 'Sent'],
    rows.map(referralLine),
    '',
  );
  return card('Referrals out', html`${list}${form}`);
}

/** On a referral's own deal page: who in the other department received it, with an edit fold. */
export function dealReferralOutPanel(
  db: DatabaseSync,
  actor: Actor,
  dealId: string,
): SafeHtml | '' {
  const deal = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} d.id, d.version, d.referred_to FROM deals d
       WHERE d.id = ? AND ${referralOutDealSql('d')}`,
    )
    .get(dealId) as { id: string; version: number; referred_to: string | null } | undefined;
  if (!deal) {
    return '';
  }
  const action = dealPath(deal.id, RECEIVER_PATH);
  const edit = isWriter(actor)
    ? addDetails({
        id: 'referred-to',
        summary: 'Change who received it',
        formAction: action,
        body: postForm(
          action,
          'Save',
          [textField('Received by', 'referredTo', deal.referred_to ?? '', { max: 200 })],
          deal.version,
        ),
      })
    : '';
  return card(
    'Referral to another department',
    html`<p>Received by: ${deal.referred_to ?? 'Not recorded'}</p>
      <p class="muted">
        Move it to Accepted, then Opened or Not pursued, as the department tells you what happened.
      </p>
      ${edit}`,
  );
}

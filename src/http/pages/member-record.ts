import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { COMPANY_ROLES, labelOf } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { card, pill } from './layout-widgets.ts';
import { companyLoansPanel, contactLoansPanel } from './loan-panels.ts';
import {
  longDate,
  recordColumns,
  recordHeader,
  recordTitle,
  summaryList,
} from './record-layout.ts';
import { companyTimelinePanel, contactTimelinePanel } from './timeline.ts';
import { table } from './widgets.ts';

type MemberRecord = {
  id: string;
  member_number: string;
  company_id: string | null;
  contact_id: string | null;
  holder_name: string;
  opened_on: string;
  closed_on: string | null;
  branch_name: string | null;
  owner_name: string | null;
};

function loadMember(db: DatabaseSync, id: string): MemberRecord {
  const row = db
    .prepare(
      `SELECT m.id, m.member_number, m.company_id, m.contact_id, m.opened_on, m.closed_on,
              coalesce(c.legal_name, p.display_name) AS holder_name,
              b.name AS branch_name, u.display_name AS owner_name
       FROM memberships m
       LEFT JOIN companies c ON c.id = m.company_id
       LEFT JOIN contacts p ON p.id = m.contact_id
       LEFT JOIN branches b ON b.id = m.branch_id
       LEFT JOIN users u ON u.id = coalesce(c.owner_id, p.owner_id)
       WHERE m.id = ? AND m.archived_at IS NULL`,
    )
    .get(id) as MemberRecord | undefined;
  if (!row) {
    throw new AppError(404, 'Membership not found');
  }
  return row;
}

type Linked = { id: string; name: string; role: string };

/** A company member's current contacts, or a person member's companies. */
function linkedRecords(db: DatabaseSync, member: MemberRecord): Linked[] {
  if (member.company_id) {
    return db
      .prepare(
        `SELECT k.id, k.display_name AS name, cc.role FROM company_contacts cc
         JOIN contacts k ON k.id = cc.contact_id
         WHERE cc.company_id = ? AND cc.ended_on IS NULL AND k.archived_at IS NULL
         ORDER BY k.display_name COLLATE NOCASE, k.id`,
      )
      .all(member.company_id) as Linked[];
  }
  return db
    .prepare(
      `SELECT c.id, c.legal_name AS name, cc.role FROM company_contacts cc
       JOIN companies c ON c.id = cc.company_id
       WHERE cc.contact_id = ? AND cc.ended_on IS NULL AND c.archived_at IS NULL
       ORDER BY c.legal_name COLLATE NOCASE, c.id`,
    )
    .all(member.contact_id ?? '') as Linked[];
}

function summary(member: MemberRecord): SafeHtml {
  const holder = member.company_id
    ? companyPath(member.company_id)
    : contactPath(member.contact_id ?? '');
  const details = summaryList([
    { label: 'Member number', value: member.member_number, strong: true },
    { label: 'Kind', value: member.company_id ? 'Company' : 'Person' },
    { label: 'Opened', value: longDate(member.opened_on) },
    { label: 'Closed', value: longDate(member.closed_on) },
    { label: 'Branch', value: member.branch_name ?? '' },
    { label: 'Owner', value: member.owner_name ?? '' },
  ]);
  return card(
    'Summary',
    html`${details}
      <p><a href="${holder}">${member.holder_name}</a></p>`,
  );
}

function linkedCard(db: DatabaseSync, member: MemberRecord): SafeHtml {
  const isCompany = member.company_id !== null;
  const toPath = isCompany ? contactPath : companyPath;
  const rows = linkedRecords(db, member).map(
    (item) =>
      html`<tr>
        <td><a href="${toPath(item.id)}">${item.name}</a></td>
        <td>${labelOf(COMPANY_ROLES, item.role)}</td>
      </tr>`,
  );
  const noun = isCompany ? 'Contact' : 'Company';
  return card(`${noun}s`, table([noun, 'Role'], rows, 'None linked.'));
}

/** The membership's own page: summary, linked records, the holder's loans and timeline. */
export function memberRecordPage(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const member = loadMember(db, id);
  const holderId = member.company_id ?? member.contact_id ?? '';
  const loans = member.company_id
    ? companyLoansPanel(db, actor, holderId)
    : contactLoansPanel(db, actor, holderId);
  const timeline = member.company_id
    ? companyTimelinePanel(db, actor, holderId)
    : contactTimelinePanel(db, actor, holderId);
  const title = `Member ${member.member_number}`;
  return layout(
    recordTitle(title, member.holder_name),
    html`${recordHeader({
      collection: { label: 'Members', href: '/members' },
      title,
      subtitle: member.holder_name,
      badge: member.closed_on ? pill('Closed', 'warn') : pill('Open', 'good'),
      symbol: 'shield',
    })}
    ${recordColumns(html`${summary(member)}${loans}${timeline}`, linkedCard(db, member))}`,
  );
}

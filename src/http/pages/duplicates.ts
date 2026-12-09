import type { DatabaseSync } from 'node:sqlite';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { card, pageHeader } from './layout-widgets.ts';

type Member = { id: string; name: string };
type Group = { key: string; members: Member[] };

function grouped(rows: { key: string; id: string; name: string }[]): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const group = groups.get(row.key) ?? { key: row.key, members: [] };
    group.members.push({ id: row.id, name: row.name });
    groups.set(row.key, group);
  }
  return [...groups.values()];
}

export function duplicateCompanies(db: DatabaseSync): Group[] {
  return grouped(
    db
      .prepare(
        `SELECT name_normalized AS key, id, legal_name AS name FROM companies
         WHERE archived_at IS NULL AND name_normalized IN (
           SELECT name_normalized FROM companies WHERE archived_at IS NULL
           GROUP BY name_normalized HAVING count(*) > 1)
         ORDER BY name_normalized, legal_name COLLATE NOCASE, id`,
      )
      .all() as { key: string; id: string; name: string }[],
  );
}

export function duplicateContacts(db: DatabaseSync): Group[] {
  return grouped(
    db
      .prepare(
        `SELECT m.value_normalized AS key, t.id, t.display_name AS name
         FROM contact_methods m JOIN contacts t ON t.id = m.contact_id
         WHERE m.kind = 'email' AND t.archived_at IS NULL AND m.value_normalized IN (
           SELECT m2.value_normalized FROM contact_methods m2
           JOIN contacts t2 ON t2.id = m2.contact_id
           WHERE m2.kind = 'email' AND t2.archived_at IS NULL
           GROUP BY m2.value_normalized HAVING count(DISTINCT t2.id) > 1)
         ORDER BY m.value_normalized, t.display_name COLLATE NOCASE, t.id`,
      )
      .all() as { key: string; id: string; name: string }[],
  );
}

function groupList(groups: Group[], path: (id: string) => string, empty: string): SafeHtml {
  if (groups.length === 0) {
    return html`<p>${empty}</p>`;
  }
  const items = groups.map((group) => {
    const links = group.members.map(
      (member) => html`<li><a href="${path(member.id)}">${member.name}</a></li>`,
    );
    return html`<li>
      <strong>${group.key}</strong>
      <ul>
        ${links}
      </ul>
    </li>`;
  });
  return html`<ul>
    ${items}
  </ul>`;
}

export function duplicatesPage(db: DatabaseSync): SafeHtml {
  return layout(
    'Possible duplicates',
    html`${pageHeader('Possible duplicates', 'Listed for review. Nothing is merged.')}
    ${card('Companies with the same name', groupList(duplicateCompanies(db), companyPath, 'No duplicate company names.'))}
    ${card('People sharing an email', groupList(duplicateContacts(db), contactPath, 'No shared emails.'))}`,
  );
}

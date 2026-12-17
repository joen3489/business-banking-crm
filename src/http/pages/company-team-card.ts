import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { teamOf } from '../../domain/company-team.ts';
import type { TeamMember } from '../../domain/company-team.ts';
import { TEAM_ROLES, labelOf } from '../../domain/vocab.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { foldCard } from './phone-fold.ts';
import { addDetails, longDate } from './record-layout.ts';
import { seenUserOptions } from './user-pickers.ts';
import { dateField, postForm, selectField, vocabOptions } from './widgets.ts';

registerSavedNotice(
  'team',
  () => html`<p class="notice" role="status">Saved. Added to the team.</p>`,
);
registerSavedNotice(
  'teamremoved',
  () => html`<p class="notice" role="status">Saved. Removed from the team.</p>`,
);

export const TEAM_PATH = '/team';

function memberItem(base: string, member: TeamMember, writable: boolean): SafeHtml {
  const since = member.since_on
    ? html` <span class="muted">since ${longDate(member.since_on)}</span>`
    : '';
  const remove = writable
    ? postForm(`${base}/${encodeURIComponent(member.id)}/remove`, 'Remove', [], member.version, {
        variant: 'secondary',
      })
    : '';
  return html`<li>
    <strong>${member.display_name}</strong> · ${labelOf(TEAM_ROLES, member.role)}${since} ${remove}
  </li>`;
}

function addForm(db: DatabaseSync, actor: Actor, base: string): SafeHtml {
  const fields = [
    selectField('Person', 'userId', seenUserOptions(db, sightOf(db, actor)), '', 'Choose a person'),
    selectField('Role', 'role', vocabOptions(TEAM_ROLES), ''),
    dateField('Since (optional)', 'sinceOn'),
  ];
  return addDetails({
    id: 'add-team',
    summary: 'Add to the team',
    formAction: base,
    body: postForm(base, 'Add to the team', fields),
  });
}

/**
 * "Relationship team": the people who serve the company beside its relationship manager. Being on
 * the team grants no sight into any team's deals or loans.
 */
export function companyTeamCard(
  db: DatabaseSync,
  actor: Actor,
  company: { id: string; owner_name: string | null },
): SafeHtml {
  const writable = actor.role !== 'analyst';
  const base = companyPath(company.id, TEAM_PATH);
  const members = teamOf(db, sightOf(db, actor), company.id);
  const manager = html`<li>
    <strong>${company.owner_name ?? 'Unassigned'}</strong> · Relationship manager
  </li>`;
  return foldCard(
    `Relationship team (${members.length + 1})`,
    html`<ul class="company-team">
        ${manager}${members.map((member) => memberItem(base, member, writable))}
      </ul>
      ${writable ? addForm(db, actor, base) : ''}`,
  );
}

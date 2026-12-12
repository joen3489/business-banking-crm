import type { DatabaseSync } from 'node:sqlite';
import { sightOf, unitVisible } from '../../auth/sight.ts';
import { AppError } from '../../errors.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader, pill, words } from './layout-widgets.ts';
import { breadcrumb, summaryList } from './record-layout.ts';
import { branchOptions, listUsers, managesUser, teamOptions } from './users.ts';
import type { UserRow } from './users.ts';
import { checkboxField, postForm, selectField } from './widgets.ts';
import { whenTag } from './when.ts';

function facts(user: UserRow): SafeHtml {
  const signedIn = user.last_sign_in_at ? whenTag(user.last_sign_in_at) : 'Never';
  return summaryList([
    { label: 'Email', value: user.email },
    { label: 'Role', value: pill(words(user.role)) },
    {
      label: 'Status',
      value: pill(words(user.status), user.status === 'active' ? 'good' : 'warn'),
    },
    { label: 'Last sign-in', value: signedIn },
  ]);
}

function forms(db: DatabaseSync, user: UserRow): SafeHtml {
  const base = `/admin/users/${encodeURIComponent(user.id)}`;
  const setBranch = postForm(
    `${base}/branch`,
    'Set branch',
    [selectField('Branch', 'branchId', branchOptions(db), user.branch_id ?? '', 'No branch')],
    user.version,
  );
  const setTeam = postForm(
    `${base}/team`,
    'Set team',
    [
      selectField('Team', 'unitId', teamOptions(db), user.unit_id),
      checkboxField('Move the deals and loans they own', 'moveBook', false),
    ],
    user.version,
  );
  const toggle = user.status === 'active' ? 'disable' : 'enable';
  const statusForm = postForm(`${base}/${toggle}`, words(toggle), [], user.version);
  return html`${card('Branch', setBranch)} ${card('Team', setTeam)}
  ${card(
    'Access',
    html`<p>${user.status === 'active' ? 'They can sign in.' : 'They cannot sign in.'}</p>
      ${statusForm}`,
  )}`;
}

/** One person's page for admins: their facts and the forms that change branch, team and status. */
export function userEditPage(db: DatabaseSync, actorSight: ReturnType<typeof sightOf>, id: string) {
  const user = listUsers(db).find((row) => row.id === id);
  if (!user || !unitVisible(actorSight, user.unit_id)) {
    throw new AppError(404, 'User not found');
  }
  const handover = managesUser(actorSight, user)
    ? html`<p><a href="/admin/users/${encodeURIComponent(user.id)}/handover">Hand over work</a></p>`
    : '';
  return layout(
    user.display_name,
    html`${breadcrumb('Users', '/admin/users', user.display_name)}
    ${pageHeader(user.display_name, `${user.unit_name}${user.branch_name ? `, ${user.branch_name}` : ''}`)}
    ${card('Details', html`${facts(user)}${handover}`)} ${forms(db, user)}`,
  );
}

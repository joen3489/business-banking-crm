import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader, pill, words } from './layout-widgets.ts';
import { postForm, selectField, table, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

type UserRow = {
  id: string;
  email: string;
  display_name: string;
  role: string;
  branch_id: string | null;
  branch_name: string | null;
  status: string;
  last_sign_in_at: string | null;
  version: number;
};

function listUsers(db: DatabaseSync): UserRow[] {
  return db
    .prepare(
      `SELECT u.id, u.email, u.display_name, u.role, u.branch_id, b.name AS branch_name,
              u.status, u.last_sign_in_at, u.version
       FROM users u LEFT JOIN branches b ON b.id = u.branch_id
       ORDER BY u.display_name COLLATE NOCASE, u.id`,
    )
    .all() as UserRow[];
}

function branchOptions(db: DatabaseSync): Option[] {
  const rows = db
    .prepare('SELECT id, name FROM branches WHERE archived = 0 ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  return rows.map((row) => [row.id, row.name] as const);
}

function actionsCell(user: UserRow, branches: Option[]): SafeHtml {
  const base = `/admin/users/${encodeURIComponent(user.id)}`;
  const setBranch = postForm(
    `${base}/branch`,
    'Set branch',
    [selectField('Branch', 'branchId', branches, user.branch_id ?? '', 'No branch')],
    user.version,
  );
  const toggle = user.status === 'active' ? 'disable' : 'enable';
  const statusForm = postForm(`${base}/${toggle}`, words(toggle), [], user.version);
  return html`<div class="actions">${setBranch} ${statusForm}</div>`;
}

function userRow(user: UserRow, branches: Option[] | null): SafeHtml {
  const signedIn = user.last_sign_in_at
    ? user.last_sign_in_at.slice(0, 16).replace('T', ' ')
    : 'Never';
  return html`<tr>
    <td>${user.email}</td>
    <td>${user.display_name}</td>
    <td>${pill(words(user.role))}</td>
    <td>${user.branch_name ?? ''}</td>
    <td>${pill(words(user.status), user.status === 'active' ? 'good' : 'warn')}</td>
    <td>${signedIn}</td>
    ${branches ? html`<td>${actionsCell(user, branches)}</td>` : ''}
  </tr>`;
}

/** Everyone who has signed in. Managers read it; admins also change branch and status. */
export function usersPage(db: DatabaseSync, actor: Actor): SafeHtml {
  const isAdmin = actor.role === 'admin';
  const branches = isAdmin ? branchOptions(db) : null;
  const headers = ['Email', 'Name', 'Role', 'Branch', 'Status', 'Last sign-in'];
  const rows = listUsers(db).map((user) => userRow(user, branches));
  return layout(
    'Users',
    html`${pageHeader(
      'Users',
      'Roles come from the Microsoft Entra app roles and are managed there, not here.',
    )}
    ${listCard(
      table(isAdmin ? [...headers, 'Change'] : headers, rows, 'Nobody has signed in yet.'),
    )}`,
  );
}

type BranchRow = { id: string; name: string; version: number; archived: number };

function branchRow(branch: BranchRow, isAdmin: boolean): SafeHtml {
  const rename = postForm(
    `/admin/branches/${encodeURIComponent(branch.id)}/rename`,
    'Rename',
    [textField('Name', 'name', branch.name, { required: true, max: 120 })],
    branch.version,
  );
  const base = `/admin/branches/${encodeURIComponent(branch.id)}`;
  const archive = branch.archived
    ? postForm(`${base}/restore`, 'Restore', [], branch.version)
    : postForm(`${base}/archive`, 'Archive', [], branch.version);
  return html`<tr>
    <td>${branch.name} ${branch.archived ? pill('Archived', 'neutral') : ''}</td>
    ${isAdmin ? html`<td>${branch.archived ? '' : rename} ${archive}</td>` : ''}
  </tr>`;
}

export function branchesPage(db: DatabaseSync, actor: Actor): SafeHtml {
  const isAdmin = actor.role === 'admin';
  const branches = db
    .prepare(
      'SELECT id, name, version, archived FROM branches ORDER BY archived, name COLLATE NOCASE',
    )
    .all() as BranchRow[];
  const rows = branches.map((branch) => branchRow(branch, isAdmin));
  const add = isAdmin
    ? card(
        'Add a branch',
        postForm('/admin/branches', 'Add branch', [
          textField('Name', 'name', '', { required: true, max: 120 }),
        ]),
      )
    : '';
  return layout(
    'Branches',
    html`${pageHeader('Branches')}
    ${listCard(table(isAdmin ? ['Branch', 'Change'] : ['Branch'], rows, 'No branches yet.'))} ${add}`,
  );
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf, unitVisible } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader, pill, words } from './layout-widgets.ts';
import { checkboxField, plain, postForm, selectField, table, textField } from './widgets.ts';
import type { Option } from './widgets.ts';
import { whenTag } from './when.ts';

type UserRow = {
  id: string;
  email: string;
  display_name: string;
  role: string;
  branch_id: string | null;
  branch_name: string | null;
  unit_id: string;
  unit_name: string;
  status: string;
  last_sign_in_at: string | null;
  version: number;
};

function listUsers(db: DatabaseSync): UserRow[] {
  return db
    .prepare(
      `SELECT u.id, u.email, u.display_name, u.role, u.branch_id, b.name AS branch_name, u.unit_id, t.name AS unit_name,
              u.status, u.last_sign_in_at, u.version
       FROM users u LEFT JOIN branches b ON b.id = u.branch_id
       JOIN units t ON t.id = u.unit_id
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

function teamOptions(db: DatabaseSync): Option[] {
  const rows = db
    .prepare('SELECT id, name FROM units WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  return rows.map((row) => [row.id, row.name] as const);
}

type Pickers = { branches: Option[]; teams: Option[] };

function actionsCell(user: UserRow, pickers: Pickers): SafeHtml {
  const base = `/admin/users/${encodeURIComponent(user.id)}`;
  const setBranch = postForm(
    `${base}/branch`,
    'Set branch',
    [selectField('Branch', 'branchId', pickers.branches, user.branch_id ?? '', 'No branch')],
    user.version,
  );
  const setTeam = postForm(
    `${base}/team`,
    'Set team',
    [
      selectField('Team', 'unitId', pickers.teams, user.unit_id),
      checkboxField('Move the deals and loans they own', 'moveBook', false),
    ],
    user.version,
  );
  const toggle = user.status === 'active' ? 'disable' : 'enable';
  const statusForm = postForm(`${base}/${toggle}`, words(toggle), [], user.version);
  return html`<div class="actions">${setBranch} ${setTeam} ${statusForm}</div>`;
}

function handoverCell(user: UserRow, sight: Sight): SafeHtml {
  const manages = sight.manages === 'all' || sight.manages.includes(user.unit_id);
  return manages
    ? html`<td>
        <a href="/admin/users/${encodeURIComponent(user.id)}/handover">Hand over work</a>
      </td>`
    : html`<td></td>`;
}

function userRow(user: UserRow, pickers: Pickers | null, sight: Sight): SafeHtml {
  const signedIn = user.last_sign_in_at ? whenTag(user.last_sign_in_at) : 'Never';
  return html`<tr>
    <td>${user.email}</td>
    <td>${user.display_name}</td>
    <td>${pill(words(user.role))}</td>
    <td>${user.branch_name ?? ''}</td>
    <td>${user.unit_name}</td>
    <td>${pill(words(user.status), user.status === 'active' ? 'good' : 'warn')}</td>
    <td>${signedIn}</td>
    ${handoverCell(user, sight)} ${pickers ? html`<td>${actionsCell(user, pickers)}</td>` : ''}
  </tr>`;
}

/** Everyone who has signed in. Managers read it; admins also change branch and status. */
/** Adds a person before their first sign-in so an import can name them as an owner. */
function preRegisterCard(db: DatabaseSync, saved: boolean): SafeHtml {
  const form = postForm(
    '/admin/users/register',
    'Add this person',
    [
      textField('Email', 'email', '', { required: true, max: 200 }),
      textField('Name', 'displayName', '', { required: true, max: 200 }),
      selectField('Role', 'role', plain(['banker', 'manager', 'analyst', 'admin']), 'banker'),
      selectField('Team', 'unitId', teamOptions(db)),
    ],
    undefined,
    { variant: 'primary' },
  );
  const notice = saved
    ? html`<p class="notice" role="status">
        Saved. They can now be named as an owner in an import.
      </p>`
    : '';
  return card(
    'Pre-register a user',
    html`${notice}
      <p>
        For someone who has not signed in yet. When they first sign in with Microsoft, this entry
        becomes their account and their role comes from Microsoft.
      </p>
      ${form}`,
  );
}

export function usersPage(db: DatabaseSync, actor: Actor, saved = false): SafeHtml {
  const isAdmin = actor.role === 'admin';
  const pickers = isAdmin ? { branches: branchOptions(db), teams: teamOptions(db) } : null;
  const headers = ['Email', 'Name', 'Role', 'Branch', 'Team', 'Status', 'Last sign-in', 'Handover'];
  const sight = sightOf(db, actor);
  const seen = listUsers(db).filter((user) => unitVisible(sight, user.unit_id));
  const rows = seen.map((user) => userRow(user, pickers, sight));
  return layout(
    'Users',
    html`${pageHeader(
      'Users',
      'Roles come from the Microsoft Entra app roles and are managed there, not here.',
    )}
    ${listCard(
      table(isAdmin ? [...headers, 'Change'] : headers, rows, 'Nobody has signed in yet.'),
    )}
    ${isAdmin ? preRegisterCard(db, saved) : ''}`,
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

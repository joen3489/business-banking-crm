import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf, unitVisible } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader, pill, words } from './layout-widgets.ts';
import { plain, postForm, selectField, table, textField } from './widgets.ts';
import type { Option } from './widgets.ts';
import { whenTag } from './when.ts';

export type UserRow = {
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

export function listUsers(db: DatabaseSync): UserRow[] {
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

export function branchOptions(db: DatabaseSync): Option[] {
  const rows = db
    .prepare('SELECT id, name FROM branches WHERE archived = 0 ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  return rows.map((row) => [row.id, row.name] as const);
}

export function teamOptions(db: DatabaseSync): Option[] {
  const rows = db
    .prepare('SELECT id, name FROM units WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  return rows.map((row) => [row.id, row.name] as const);
}

export function managesUser(sight: Sight, user: UserRow): boolean {
  return sight.manages === 'all' || sight.manages.includes(user.unit_id);
}

function userRow(user: UserRow, isAdmin: boolean, sight: Sight): SafeHtml {
  const signedIn = user.last_sign_in_at ? whenTag(user.last_sign_in_at) : 'Never';
  const off = user.status === 'active' ? '' : pill('Disabled', 'warn');
  const base = `/admin/users/${encodeURIComponent(user.id)}`;
  const link = isAdmin
    ? html`<a href="${base}">Edit</a>`
    : html`<a href="${base}/handover">Hand over work</a>`;
  const open = isAdmin || managesUser(sight, user);
  return html`<tr>
    <td><strong>${user.display_name}</strong> ${off}</td>
    <td>${user.email}</td>
    <td>${pill(words(user.role))}</td>
    <td>${user.unit_name}</td>
    <td>${signedIn}</td>
    <td>${open ? link : ''}</td>
  </tr>`;
}

/** The people whose name, email, role or team contains every word typed in the filter box. */
export function matchesFilter(user: UserRow, query: string): boolean {
  const haystack = [user.display_name, user.email, words(user.role), user.unit_name]
    .join(' ')
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

function filterCard(query: string): SafeHtml {
  const clear = query ? html`<a class="button tertiary small" href="/admin/users">Clear</a>` : '';
  return html`<form class="filters" method="get" action="/admin/users" role="search">
    <label
      >Find a person
      <input
        type="search"
        name="q"
        value="${query}"
        maxlength="100"
        placeholder="Name, email, role or team"
    /></label>
    <div class="filter-actions"><button type="submit">Filter</button>${clear}</div>
  </form>`;
}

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
  return html`<details class="card add-user" id="pre-register" ${saved ? 'open' : ''}>
    <summary><h2>Pre-register a user</h2></summary>
    <div class="card-body">
      ${notice}
      <p>
        For someone who has not signed in yet. When they first sign in with Microsoft, this entry
        becomes their account and their role comes from Microsoft.
      </p>
      ${form}
    </div>
  </details>`;
}

export function usersPage(db: DatabaseSync, actor: Actor, query = '', saved = false): SafeHtml {
  const isAdmin = actor.role === 'admin';
  const headers = ['Name', 'Email', 'Role', 'Team', 'Last sign-in', ''];
  const sight = sightOf(db, actor);
  const seen = listUsers(db).filter((user) => unitVisible(sight, user.unit_id));
  const shown = seen.filter((user) => matchesFilter(user, query));
  const rows = shown.map((user) => userRow(user, isAdmin, sight));
  const empty = query ? 'Nobody matches that.' : 'Nobody has signed in yet.';
  const count = query ? `${shown.length} of ${seen.length} people` : `${seen.length} people`;
  return layout(
    'Users',
    html`${pageHeader(
        'Users',
        `${count}. Roles come from the Microsoft Entra app roles and are managed there, not here.`,
      )}
      <section class="card list-card">${filterCard(query)} ${table(headers, rows, empty)}</section>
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

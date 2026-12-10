import type { DatabaseSync } from 'node:sqlite';
import { ROOT_UNIT_ID } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader, pill } from './layout-widgets.ts';
import { checkboxField, postForm, selectField, table, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

type UnitRow = {
  id: string;
  parent_id: string | null;
  name: string;
  segregated: number;
  archived_at: string | null;
  version: number;
  people: number;
};

type LinkRow = {
  id: string;
  unit_a_id: string;
  unit_b_id: string;
  effect: string;
  version: number;
};

const BASE = '/admin/teams';

function loadUnits(db: DatabaseSync): UnitRow[] {
  return db
    .prepare(
      `SELECT u.id, u.parent_id, u.name, u.segregated, u.archived_at, u.version,
              (SELECT count(*) FROM users m WHERE m.unit_id = u.id AND m.status = 'active') AS people
       FROM units u ORDER BY u.name COLLATE NOCASE, u.id`,
    )
    .all() as UnitRow[];
}

type Branch = { unit: UnitRow; depth: number };

/** The tree in reading order: each team, then the teams under it. */
function flatten(units: UnitRow[]): Branch[] {
  const children = new Map<string | null, UnitRow[]>();
  for (const unit of units) {
    children.set(unit.parent_id, [...(children.get(unit.parent_id) ?? []), unit]);
  }
  const ordered: Branch[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const unit of children.get(parentId) ?? []) {
      ordered.push({ unit, depth });
      visit(unit.id, depth + 1);
    }
  };
  visit(null, 0);
  return ordered;
}

function descendantIds(branches: Branch[], unitId: string): Set<string> {
  const start = branches.findIndex((branch) => branch.unit.id === unitId);
  const found = new Set<string>([unitId]);
  const base = branches[start]?.depth ?? 0;
  for (let at = start + 1; at < branches.length && (branches[at]?.depth ?? 0) > base; at += 1) {
    found.add((branches[at] as Branch).unit.id);
  }
  return found;
}

function teamOptions(branches: Branch[], leave: Set<string> = new Set()): Option[] {
  return branches
    .filter(({ unit }) => !unit.archived_at && !leave.has(unit.id))
    .map(({ unit, depth }) => [unit.id, `${'– '.repeat(depth)}${unit.name}`] as const);
}

function teamForms(branch: Branch, branches: Branch[]): SafeHtml {
  const { unit } = branch;
  const base = `${BASE}/${encodeURIComponent(unit.id)}`;
  if (unit.archived_at) {
    return postForm(`${base}/restore`, 'Restore', [], unit.version);
  }
  const rename = postForm(
    `${base}/rename`,
    'Rename',
    [textField('Name', 'name', unit.name, { required: true, max: 120 })],
    unit.version,
  );
  const add = postForm(`${BASE}`, 'Add team under this one', [
    textField('New team name', 'name', '', { required: true, max: 120 }),
    html`<input type="hidden" name="parentId" value="${unit.id}" />`,
  ]);
  if (unit.id === ROOT_UNIT_ID) {
    return html`${rename} ${add}`;
  }
  const move = postForm(
    `${base}/move`,
    'Move',
    [
      selectField(
        'Move under',
        'parentId',
        teamOptions(branches, descendantIds(branches, unit.id)),
        unit.parent_id ?? '',
      ),
    ],
    unit.version,
  );
  const wall = postForm(
    `${base}/wall`,
    'Save wall',
    [checkboxField('Walled off from the other teams', 'segregated', unit.segregated === 1)],
    unit.version,
  );
  const archive = postForm(`${base}/archive`, 'Archive', [], unit.version);
  return html`${rename} ${move} ${wall} ${add} ${archive}`;
}

function teamRow(branch: Branch, branches: Branch[]): SafeHtml {
  const { unit, depth } = branch;
  const label = `${'– '.repeat(depth)}${unit.name}`;
  const tags = html`${unit.segregated ? pill('Walled', 'warn') : ''}
  ${unit.archived_at ? pill('Archived', 'neutral') : ''}`;
  return html`<tr>
    <td>${label} ${tags}</td>
    <td>${unit.people}</td>
    <td>
      <details>
        <summary>Change</summary>
        ${teamForms(branch, branches)}
      </details>
    </td>
  </tr>`;
}

function linkRow(link: LinkRow, names: Map<string, string>): SafeHtml {
  const effect = link.effect === 'block' ? pill('Blocked', 'bad') : pill('Shared', 'good');
  return html`<tr>
    <td>${names.get(link.unit_a_id) ?? ''}</td>
    <td>${names.get(link.unit_b_id) ?? ''}</td>
    <td>${effect}</td>
    <td>
      ${postForm(`${BASE}/links/${encodeURIComponent(link.id)}/remove`, 'Remove', [], link.version)}
    </td>
  </tr>`;
}

function linksCard(db: DatabaseSync, branches: Branch[]): SafeHtml {
  const links = db
    .prepare('SELECT id, unit_a_id, unit_b_id, effect, version FROM unit_links ORDER BY created_at')
    .all() as LinkRow[];
  const names = new Map(branches.map(({ unit }) => [unit.id, unit.name]));
  const options = teamOptions(branches);
  const form = postForm(`${BASE}/links`, 'Save link', [
    selectField('First team', 'unitAId', options, ''),
    selectField('Second team', 'unitBId', options, ''),
    selectField(
      'Effect',
      'effect',
      [
        ['block', 'Block: neither team sees the other'],
        ['share', 'Share: reopen a wall between the two'],
      ],
      'block',
    ),
  ]);
  const rows = links.map((link) => linkRow(link, names));
  return html`${listCard(table(['First team', 'Second team', 'Effect', ''], rows, 'No links.'))}
  ${card('Link two teams', form)}`;
}

/** The team tree, walls and links. Admins only; the route guards it. */
export function unitsPage(db: DatabaseSync): SafeHtml {
  const branches = flatten(loadUnits(db));
  const rows = branches.map((branch) => teamRow(branch, branches));
  return layout(
    'Teams',
    html`${pageHeader(
      'Teams',
      'People start in All teams and see everything. Wall a team off to hide its work from the others; a manager still sees their own line.',
    )}
    ${listCard(table(['Team', 'People', 'Change'], rows, 'No teams.'))} ${linksCard(db, branches)}`,
  );
}

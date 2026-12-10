import assert from 'node:assert/strict';
import { test } from 'node:test';
import { html, layout } from '../src/http/html.ts';
import { withScope } from '../src/http/form-state.ts';
import { statTiles } from '../src/http/pages/layout-widgets.ts';
import { filterActions, postForm, table } from '../src/http/pages/widgets.ts';

test('postForm picks the button variant from the label and confirms hard-to-undo actions', () => {
  const save = postForm('/x', 'Save', []).toString();
  assert.match(save, /<button type="submit" class="primary">Save<\/button>/);
  const move = postForm('/x', 'Move', []).toString();
  assert.match(move, /<button type="submit"\s*>Move<\/button>/);
  const archive = postForm('/x', 'Archive', [], 1).toString();
  assert.match(archive, /<details class="confirm">/);
  assert.match(archive, /<summary class="button danger small">Archive<\/summary>/);
  assert.match(archive, /Are you sure\?/);
  assert.match(archive, /class="danger small">Yes, archive<\/button>/);
  const deactivate = postForm('/x', 'Deactivate', [], 1).toString();
  assert.doesNotMatch(deactivate, /<details/);
  assert.match(deactivate, /class="danger small">Deactivate<\/button>/);
});

test('postForm honours an explicit variant and size', () => {
  const small = postForm('/x', 'Move', [], 1, { variant: 'secondary', small: true }).toString();
  assert.match(small, /class="small">Move<\/button>/);
});

test('table has a header with column scopes and a body', () => {
  const rows = [
    html`<tr>
      <td>a</td>
      <td>1</td>
    </tr>`,
  ];
  const out = table(['Name', 'Amount'], rows, 'none', [2]).toString();
  assert.match(out, /<table class="num-2">\s*<thead>\s*<tr>\s*<th scope="col">Name<\/th>/);
  assert.match(out, /<tbody>\s*<tr>/);
});

test('Clear shows only when a filter is set', () => {
  assert.doesNotMatch(filterActions().toString(), /Clear/);
  const bare = withScope('/deals', undefined, () => filterActions().toString());
  assert.doesNotMatch(bare, /Clear/);
  const set = withScope('/deals?status=won', undefined, () => filterActions().toString());
  assert.match(set, /<a class="button tertiary small" href="\/deals">Clear<\/a>/);
  const tab = withScope('/tasks?tab=team', undefined, () => filterActions().toString());
  assert.doesNotMatch(tab, /Clear/);
});

test('stat tiles mute zero and color a bad figure only above zero', () => {
  const tiles = statTiles([
    { label: 'Overdue', value: 0, bad: true },
    { label: 'Late', value: 3, bad: true },
    { label: 'Money', value: '$0.00' },
    { label: 'Plain', value: 5 },
  ]).toString();
  assert.match(tiles, /class="tile zero">\s*<div class="label">Overdue/);
  assert.match(tiles, /class="tile bad">\s*<div class="label">Late/);
  assert.match(tiles, /class="tile zero">\s*<div class="label">Money/);
  assert.match(tiles, /class="tile">\s*<div class="label">Plain/);
});

test('every page opens with a skip link to the main landmark', () => {
  const page = layout('Title', html`<p>x</p>`).toString();
  assert.match(page, /<a class="skip-link" href="#main">/);
  assert.match(page, /<main id="main"/);
});

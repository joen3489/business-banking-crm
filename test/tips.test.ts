import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { html } from '../src/http/html.ts';
import { statTiles } from '../src/http/pages/layout-widgets.ts';
import type { TableSort } from '../src/http/pages/sorting.ts';
import { table } from '../src/http/pages/table.ts';
import { GLOSSARY, glossary, termLabel } from '../src/http/pages/terms.ts';
import { tip } from '../src/http/pages/tip.ts';
import { classifyDeal } from '../src/http/pages/today-deals.ts';
import { STYLESHEET_PARTS } from '../src/http/static-assets.ts';

const root = join(import.meta.dirname, '..');

test('a tip is a label, a named button and a tooltip it describes, with no title', () => {
  const markup = tip('Weighted', 'Amount times chance.').toString();
  const id = /aria-describedby="(tip-x?\d+)"/.exec(markup)?.[1];
  assert.ok(id);
  assert.match(markup, /<span class="tip"><span class="tip-label">Weighted<\/span>/);
  assert.match(
    markup,
    /<button\s+type="button"\s+class="tip-mark"\s+aria-label="What is Weighted\?"/,
  );
  assert.match(
    markup,
    new RegExp(`role="tooltip" id="${id}" class="tip-text">Amount times chance.`),
  );
  assert.doesNotMatch(markup, /title=/);
});

test('each tip gets its own id, and text is escaped', () => {
  const first = tip('A', 'x').toString();
  const second = tip('A', '<b>&</b>').toString();
  const idOf = (markup: string) => /id="(tip-x?\d+)"/.exec(markup)?.[1];
  assert.notEqual(idOf(first), idOf(second));
  assert.match(second, /&lt;b&gt;&amp;&lt;\/b&gt;/);
});

test('a markup label names the button by its plain word', () => {
  const markup = tip(html`<a href="/x">Open deals</a>`, 'Defined.').toString();
  assert.match(markup, /aria-label="What is Open deals\?"/);
  assert.match(tip(html`<a>x</a>`, 'y', 'Due').toString(), /aria-label="What is Due\?"/);
});

test('termLabel draws a glossary tip, and glossary lines come from the same entries', () => {
  const label = termLabel('coverage', 'Coverage').toString();
  assert.match(label, /class="tip"/);
  assert.ok(label.includes(GLOSSARY.coverage.text.slice(0, 40)));
  assert.doesNotMatch(label, /<abbr|title=/);
  assert.match(glossary(['commit']).toString(), /<li>Commit: Deals you expect to close/);
});

test('a tile with a definition shows it in a tip instead of a sub-line', () => {
  const tiles = statTiles([
    { label: 'Weighted pipeline', value: '$7.4M', hint: 'Amount × chance to close' },
    { label: 'Custom', value: 3, hint: 'Own words.' },
  ]).toString();
  assert.match(tiles, /aria-label="What is Weighted pipeline\?"/);
  assert.ok(tiles.includes(GLOSSARY.weighted.text.replaceAll("'", '&#39;')));
  assert.match(tiles, /aria-label="What is Custom\?"[\s\S]*class="tip-text">Own words\./);
  assert.doesNotMatch(tiles, /class="hint"|title=/);
});

test('a linked tile with a tip keeps the link on its label, never around the button', () => {
  const tiles = statTiles([
    { label: 'Open deals', value: 13, note: '$13.1M', href: '/deals?owner=mine' },
  ]).toString();
  assert.match(tiles, /<div class="tile linked">/);
  assert.match(
    tiles,
    /<a\s+class="tile-link"\s+href="\/deals\?owner=mine"\s+aria-current="false"\s*>Open deals<\/a\s*>/,
  );
  assert.doesNotMatch(tiles, /<a[^>]*>[^]*<button[^]*<\/a/);
  const plain = statTiles([{ label: 'Plain', value: 1, href: '/x' }]).toString();
  assert.match(plain, /<a\s+class="tile"\s+href="\/x"/);
});

test('table headings take a hint, and glossary headings get theirs without one', () => {
  const rows = [
    html`<tr>
      <td>a</td>
      <td>1</td>
      <td>2</td>
      <td>3</td>
    </tr>`,
  ];
  const markup = table(['Deal', 'Weighted', 'Days in stage', 'Score'], rows, 'None', [], [], {
    hint: { Score: 'How likely, by our own measure.' },
  }).toString();
  for (const word of ['Weighted', 'Days in stage', 'Score']) {
    assert.match(markup, new RegExp(`aria-label="What is ${word}\\?"`), word);
  }
  assert.doesNotMatch(markup, /What is Deal\?/);
  assert.match(markup, /How likely, by our own measure\./);
  assert.match(markup, /<td data-label="Weighted">1<\/td>/);
});

test('a sortable heading keeps its sort link inside the tip label, named without the arrow', () => {
  const rows = [
    html`<tr>
      <td>a</td>
    </tr>`,
  ];
  const sort: TableSort = {
    current: { key: 'weighted', dir: 'desc' },
    params: new URLSearchParams(),
    keys: ['weighted'],
  };
  const markup = table(['Weighted'], rows, 'None', [], [], { sort }).toString();
  assert.match(markup, /<span class="tip-label"><a class="sort-link"/);
  assert.match(markup, /aria-label="What is Weighted\?"/);
});

test('the stuck line matches the rule Today uses: 21 quiet days, over 30 in stage, no next step, past close', () => {
  const base = {
    id: 'd',
    name: 'D',
    company_id: 'c',
    company_name: 'C',
    expected_close_on: null,
    next_step: 'Call',
    stage_entered_at: '2026-11-16',
    created_at: '2026-11-16',
    last_activity: '2026-11-26',
  };
  const today = '2026-12-16';
  assert.equal(classifyDeal(base, today).group, null, '20 quiet days, 30 in stage');
  assert.equal(classifyDeal({ ...base, last_activity: '2026-11-25' }, today).group, 'stuck');
  assert.equal(classifyDeal({ ...base, stage_entered_at: '2026-11-15' }, today).group, 'stuck');
  assert.equal(classifyDeal({ ...base, next_step: ' ' }, today).group, 'stuck');
  assert.equal(classifyDeal({ ...base, expected_close_on: '2026-12-15' }, today).group, 'stuck');
  assert.match(
    GLOSSARY.stuck.text,
    /21 days or more, more than 30 days in one stage, no next step/,
  );
});

test('docs/glossary.md prints every definition', () => {
  const doc = readFileSync(join(root, 'docs/glossary.md'), 'utf8');
  for (const entry of Object.values(GLOSSARY)) {
    assert.ok(doc.includes(`**${entry.word}**`), entry.word);
    assert.ok(doc.includes(entry.text), entry.word);
  }
});

test('tip styles load before the theme and hide with a stacked table and on paper', () => {
  const parts = STYLESHEET_PARTS as readonly string[];
  assert.ok(parts.indexOf('tip.css') < parts.indexOf('theme.css'));
  const css = readFileSync(join(root, 'src/http/static/tip.css'), 'utf8');
  assert.match(css, /\.tip:focus-within \.tip-text/);
  assert.match(css, /\.tip:hover \.tip-text/);
  assert.match(css, /position-try-fallbacks/);
  assert.match(css, /@media print \{\s+\.tip-mark,\s+\.tip-text \{\s+display: none;/);
  assert.match(css, /max-width: 899px\) \{\s+thead \.tip \.tip-mark/);
});

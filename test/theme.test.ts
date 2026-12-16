import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STYLESHEET_PARTS } from '../src/http/static-assets.ts';

const partText = (name: string) =>
  readFileSync(new URL(`../src/http/static/${name}`, import.meta.url), 'utf8');

/** Every rule with no rule nested inside it, as its selector and its declarations. */
function innerRules(css: string): { selector: string; body: string }[] {
  const withoutComments = css.replaceAll(/\/\*[\s\S]*?\*\//g, '');
  return [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1]!.trim(),
    body: match[2]!,
  }));
}

test('every stylesheet part stays under 400 lines, and the two theme parts load last', () => {
  for (const name of STYLESHEET_PARTS) {
    const lines = partText(name).split('\n').length;
    assert.ok(lines <= 400, `${name} has ${lines} lines`);
  }
  assert.deepEqual(STYLESHEET_PARTS.slice(-2), ['theme.css', 'theme-pages.css']);
});

test('no card or tile clips what overflows it, so a hover tip can open over its edge', () => {
  const boxes = /\.(card|card-body|tile|tiles)(?![\w-])[^,\s>+~]*$/;
  for (const name of STYLESHEET_PARTS) {
    for (const rule of innerRules(partText(name))) {
      const clipping = /(^|;|\s)overflow(-[xy])?\s*:\s*(hidden|clip)/.test(rule.body);
      const targetsBox = rule.selector.split(',').some((part) => boxes.test(part.trim()));
      assert.ok(!(clipping && targetsBox), `${name}: ${rule.selector}`);
    }
  }
});

test('forced colors keep the current link, pressed switches, pills and chart keys visible', () => {
  const css = partText('theme-pages.css');
  const forced = css.slice(css.indexOf('@media (forced-colors: active)'));
  assert.ok(forced.length > 0 && css.includes('@media (forced-colors: active)'));
  for (const selector of [
    ".nav-group a[aria-current='page']",
    ".tabbar a[aria-current='page']",
    ".segmented button[aria-pressed='true']",
    'a.tile[aria-current=',
    '.pill',
    '.chart .swatch',
  ]) {
    assert.ok(forced.includes(selector), selector);
  }
  assert.match(forced, /background: Highlight;\s+color: HighlightText;/);
});

test('a tablet in portrait gets a compact navy bar with Menu, not the whole sidebar stacked', () => {
  const css = partText('theme-pages.css');
  const tablet = css.slice(css.indexOf('@media (min-width: 560px) and (max-width: 791px)'));
  assert.ok(css.includes('@media (min-width: 560px) and (max-width: 791px)'));
  assert.match(tablet, /\.nav-toggle:not\(:checked\) ~ nav \{\s+display: none;/);
  assert.match(tablet, /\.sidebar \.nav-toggle-label \{\s+display: inline-flex;/);
});

test('a table that fills a card body has no inset heading band on screen', () => {
  const css = partText('theme.css');
  assert.match(
    css,
    /@media screen \{\s+\.card > \.card-body > table \{\s+width: calc\(100% \+ 2 \* var\(--space-5\)\);\s+margin-inline: calc\(-1 \* var\(--space-5\)\);/,
  );
});

/** Hover tips: open on hover, Tab and tap; stay on screen inside cards and at the right edge; wired for screen readers. */
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import { journey } from './support.ts';

const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true };

/** Set TIP_SHOTS to a folder to keep screenshots of the open tips. */
async function shoot(page: Page, name: string): Promise<void> {
  const folder = process.env.TIP_SHOTS;
  if (folder) {
    mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: join(folder, `${name}.png`) });
  }
}

function tipOf(mark: Locator): Locator {
  return mark.locator('xpath=following-sibling::span[@role="tooltip"]');
}

/** The open tip is inside the viewport and is what the browser hits at its corners: nothing clips or covers it. */
async function assertFullyShown(page: Page, mark: Locator, label: string): Promise<void> {
  const text = tipOf(mark);
  await text.waitFor({ state: 'visible' });
  const box = await text.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(box && viewport, label);
  assert.ok(box.x >= 0 && box.y >= 0, `${label}: starts on screen`);
  assert.ok(box.x + box.width <= viewport.width, `${label}: right edge on screen`);
  assert.ok(box.y + box.height <= viewport.height, `${label}: bottom edge on screen`);
  const corners = [
    [box.x + 3, box.y + 3],
    [box.x + box.width - 3, box.y + box.height - 3],
  ];
  for (const [left, top] of corners) {
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x as number, y as number)?.closest('.tip-text')?.id,
      [left, top],
    );
    assert.equal(hit, await text.getAttribute('id'), `${label}: not clipped at ${left},${top}`);
  }
}

/** Every mark names its word, points at a tooltip that exists once, and sits in no link; no tip carries a title. */
async function assertWired(page: Page): Promise<void> {
  const problems = await page.evaluate(() => {
    const found: string[] = [];
    for (const mark of document.querySelectorAll('.tip-mark')) {
      const id = mark.getAttribute('aria-describedby') ?? '';
      const targets = document.querySelectorAll(`[id="${id}"]`);
      if (targets.length !== 1 || targets[0]?.getAttribute('role') !== 'tooltip') {
        found.push(`bad target ${id}`);
      }
      if (!/^What is .+\?$/.test(mark.getAttribute('aria-label') ?? '')) {
        found.push(`unnamed mark ${id}`);
      }
      if (mark.closest('a')) {
        found.push(`mark inside a link ${id}`);
      }
    }
    if (document.querySelector('.tip[title], .tip [title]')) {
      found.push('title on a tip');
    }
    return found;
  });
  assert.deepEqual(problems, []);
}

journey('Hover tips explain figures on a wide screen (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair', DESKTOP);
  await assertWired(page);
  const weighted = page.getByRole('button', { name: 'What is Weighted pipeline?' });
  await weighted.hover();
  await assertFullyShown(page, weighted, 'Weighted pipeline tile');
  const rightmost = page.locator('.tiles .tile').last().locator('.tip-mark');
  await rightmost.hover();
  await assertFullyShown(page, rightmost, 'right-edge tile');
  await shoot(page, 'desktop-today-right-tile');

  await page.mouse.move(5, 5);
  await page.locator('h1').click();
  for (let step = 0; step < 60; step += 1) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.classList.contains('tip-mark'))) {
      break;
    }
  }
  const focused = page.locator('.tip-mark:focus');
  await assertFullyShown(page, focused, 'tip on Tab focus');

  const openDeals = page.getByRole('button', { name: 'What is Open deals?' });
  await openDeals.click();
  assert.match(page.url(), /\/$/, 'the mark on a linked tile does not follow the link');
  await page
    .locator('.tile.linked')
    .first()
    .click({ position: { x: 20, y: 60 } });
  await page.waitForURL(/\/deals\?owner=mine/);

  await page.goto(`${env.origin}/pipeline`);
  await assertWired(page);
  const lastTouch = page.getByRole('button', { name: 'What is Last touch?' }).first();
  await lastTouch.hover();
  await assertFullyShown(page, lastTouch, 'table header inside a card');
  await shoot(page, 'desktop-pipeline-header');
  assertClean();
});

journey('Hover tips open on tap on a phone (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair', PHONE);
  await assertWired(page);
  const due = page.getByRole('button', { name: 'What is Due today?' });
  await due.tap();
  await assertFullyShown(page, due, 'right-edge tile on a phone');
  await shoot(page, 'phone-today-tile');

  await page.goto(`${env.origin}/pipeline`);
  await assertWired(page);
  const weighted = page.getByRole('button', { name: 'What is Weighted?' }).first();
  await weighted.tap();
  await assertFullyShown(page, weighted, 'pipeline tile on a phone');
  const stacked = page.locator('thead .tip-mark').first();
  assert.equal(await stacked.isVisible(), false, 'a stacked table hides its heading tips');
  await shoot(page, 'phone-pipeline-tile');
  assertClean();
});

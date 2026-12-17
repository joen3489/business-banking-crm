/** List pages on a laptop: readable columns, sortable headers, folded filters and a bulk Set owner. */
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { expect, journey, openFolded } from './support.ts';

const LAPTOP = { viewport: { width: 1440, height: 900 } };
const EXTRA_COLUMNS = ['name', 'stage', 'amount', 'owner', 'close', 'weighted', 'next']
  .concat(['company', 'product', 'referral'])
  .map((key) => `cols=${key}`)
  .join('&');

type TableFit = { table: number; card: number; pageOverflow: number };

/** The list table's full width, its card's inner width, and how far main scrolls sideways. */
async function tableFit(page: Page): Promise<TableFit> {
  return page.evaluate(() => {
    const table = document.querySelector('main .list-card table');
    const card = table?.closest('.list-card');
    const main = document.querySelector('main');
    return {
      table: table?.scrollWidth ?? 0,
      card: card?.clientWidth ?? 0,
      pageOverflow: (main?.scrollWidth ?? 0) - (main?.clientWidth ?? 0),
    };
  });
}

journey('Lists on a laptop (Marcus)', async (env) => {
  const { page, assertClean } = await env.signInAs('Marcus Oyelaran', LAPTOP);
  await page.goto(`${env.origin}/deals`);
  const widths = await page.evaluate(() =>
    [...document.querySelectorAll('main table tbody tr:not(.total) td:not(.pick)')].map((cell) =>
      Math.round(cell.getBoundingClientRect().width),
    ),
  );
  assert.ok(widths.length > 0);
  assert.ok(Math.min(...widths) >= 100, `a deals cell is ${Math.min(...widths)}px wide`);
  const fit = await tableFit(page);
  assert.ok(fit.table <= fit.card, `the deals table is ${fit.table}px in a ${fit.card}px card`);
  const heading = page.locator('th[aria-sort="ascending"]');
  await expect(heading).toBeVisible();
  await page.locator('th a.sort-link', { hasText: 'Amount' }).click();
  await expect(page.locator('th[aria-sort="ascending"]', { hasText: 'Amount' })).toBeVisible();

  const first = page.locator('input[name="dealId"]').first();
  await first.check();
  await openFolded(page, 'Bulk actions on ticked rows');
  await page.locator('.bulk-bar input[name="ownerId"]').fill('Tom Reyes');
  await page.getByRole('button', { name: 'Set owner' }).click();
  await expect(page.getByText(/Moved 1 deal to Tom Reyes|left as they were/)).toBeVisible();
  const undo = page.locator('.notice').getByRole('button', { name: 'Undo' });
  if ((await undo.count()) > 0) {
    await undo.click();
    await expect(page.locator('input[name="dealId"]').first()).toBeVisible();
  }
  await page.goto(`${env.origin}/deals?status=won`);
  await expect(
    page.locator('details.filter-fold > summary', { hasText: 'Filters · 1 on' }),
  ).toBeVisible();

  // Columns: tick Product on, untick Owner, and the table follows.
  await openFolded(page, 'Columns');
  await page.locator('.column-chooser input[name="cols"][value="product"]').check();
  await page.locator('.column-chooser input[name="cols"][value="owner"]').uncheck();
  await page.getByRole('button', { name: 'Show columns' }).click();
  await expect(page.locator('main table th', { hasText: 'Product' })).toBeVisible();
  await expect(page.locator('main table th', { hasText: 'Owner' })).toHaveCount(0);
  await page.goto(`${env.origin}/deals?${EXTRA_COLUMNS}`);
  const wide = await tableFit(page);
  assert.ok(wide.table > wide.card, 'ten deal columns are wider than the card');
  assert.equal(wide.pageOverflow, 0, 'the extra columns scroll inside the card, not the page');
  assertClean();
});

journey('Saved views, search and Meetings (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair', LAPTOP);
  await page.goto(`${env.origin}/deals?owner=mine&status=open&sort=amount&dir=desc`);
  await page.locator('summary', { hasText: 'Save this view' }).click();
  await page.locator('input[name="name"]').fill('Biggest first');
  await page.getByRole('button', { name: 'Save view' }).click();
  await expect(page.getByText('Biggest first: Saved.')).toBeVisible();
  await expect(
    page.locator('.view-tabs a[aria-current="true"]', { hasText: 'Biggest first' }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Closing this quarter' }).click();
  await expect(page.getByRole('heading', { name: 'Deals', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Biggest first' }).click();
  await page.locator('summary', { hasText: 'Rename or delete this view' }).click();
  await page.getByRole('button', { name: 'Rename' }).click();
  await expect(page.getByText('Biggest first: Renamed.')).toBeVisible();
  await page.locator('summary', { hasText: 'Rename or delete this view' }).click();
  await page.locator('details.confirm > summary', { hasText: 'Delete view' }).click();
  await page.getByRole('button', { name: 'Yes, delete view' }).click();
  await expect(page.getByText('Deleted the view.')).toBeVisible();

  await page.goto(`${env.origin}/search?q=Larkspur+Dental+Group+Term+loan`);
  await expect(page.getByRole('heading', { name: /Larkspur/, level: 1 })).toBeVisible();
  const larkspurDeal = page.url();

  // Search with nothing typed lists what was opened last; the New menu does too.
  await page.goto(`${env.origin}/search`);
  const recent = page.locator('main a', { hasText: 'Larkspur Dental Group Term loan' });
  await expect(recent).toBeVisible();
  await page.locator('summary:visible', { hasText: 'New' }).first().click();
  const firstRecent = page.locator('.new-menu .menu-items a').first();
  assert.equal(await firstRecent.getAttribute('href'), new URL(larkspurDeal).pathname);

  // A page's name goes straight there; a miss offers the New forms filled in.
  await page.locator('form.search input[name="q"]').fill('key dates');
  await page.locator('form.search input[name="q"]').press('Enter');
  await expect(page.getByRole('heading', { name: 'Key dates', level: 1 })).toBeVisible();
  await page.goto(`${env.origin}/search?q=Juniper+Kiln`);
  await page.getByRole('link', { name: 'New company "Juniper Kiln"' }).click();
  assert.equal(await page.getByLabel('Legal name').inputValue(), 'Juniper Kiln');

  await page.goto(`${env.origin}/meetings`);
  await expect(page.getByRole('heading', { name: 'Meetings', level: 1 })).toBeVisible();
  assertClean();
});

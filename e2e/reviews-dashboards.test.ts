/** The annual relationship review, the relationship summary to print, and dashboards. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/R2-LATER2';

function shooter(page: Page) {
  mkdirSync(SHOTS, { recursive: true });
  return (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

const SIZES = [
  [1440, 900, 'desktop'],
  [393, 852, 'phone'],
] as const;

journey('Banker starts, saves and undoes an annual relationship review (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');
  const shot = shooter(page);
  for (const [width, height, size] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.goto(`${env.origin}/key-dates?kind=company_review`);
    await expect(page.getByText('In 20 days').first()).toBeVisible();
    await shot(`01-key-dates-review-${size}`);
    const row = page.getByRole('row').filter({ hasText: 'Brindle Creek Bakery' });
    await row.getByRole('link', { name: 'Brindle Creek Bakery' }).click();
    await shot(`02-company-review-card-${size}`);
    await page.goBack();
    await row.getByRole('link', { name: 'Start review' }).click();
    await expect(
      page.getByRole('heading', { name: 'Loans, maturities and ticklers' }),
    ).toBeVisible();
    await shot(`03-review-page-${size}`);
    await page.goto(`${page.url().replace('/review', '/prep')}?view=summary`);
    await expect(page.getByText(/Printed by Priya Nair, on/)).toBeVisible();
    await shot(`04-relationship-summary-${size}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ media: 'print' });
  await shot('05-relationship-summary-print');
  await page.emulateMedia({ media: 'screen' });
  await page.getByRole('link', { name: 'Back to the company' }).click();
  await page.getByRole('link', { name: 'Start review' }).first().click();
  await page.locator('textarea[name="notes"]').fill('Owner confirmed the second location.');
  await page.locator('input[name="taskTitle1"]').fill('Collect the 2026 statements');
  await page.getByRole('button', { name: 'Save review' }).click();
  await expect(page.getByText(/Saved\. Relationship review logged\. Next review/)).toBeVisible();
  await shot('06-review-saved-desktop');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText(/Undone\. The review and its date change/)).toBeVisible();
  assertClean();
});

journey('Manager builds and reads a dashboard of saved reports (Marcus)', async (env) => {
  const { page, assertClean } = await env.signInAs('Marcus Oyelaran');
  const shot = shooter(page);
  for (const [width, height, size] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.goto(`${env.origin}/dashboards`);
    await shot(`10-dashboards-${size}`);
    await page.getByRole('link', { name: 'SBA desk' }).click();
    await expect(page.getByRole('link', { name: 'Open SBA deals by stage' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Won this quarter by product' })).toBeVisible();
    await shot(`11-sba-desk-${size}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${env.origin}/dashboards`);
  await page.locator('input[name="name"]').fill('My Monday numbers');
  await page.getByRole('button', { name: 'Create dashboard' }).click();
  await expect(page.getByText('Saved. Add reports below.')).toBeVisible();
  await page
    .locator('select[name="savedReportId"]')
    .selectOption({ label: 'Loans maturing soonest' });
  await page.locator('select[name="display"]').selectOption('table');
  await page.getByRole('button', { name: 'Add to dashboard' }).click();
  await expect(page.getByText('Saved. Report added to the dashboard.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Loans maturing soonest' })).toBeVisible();
  await shot('12-new-dashboard-desktop');
  assertClean();
});

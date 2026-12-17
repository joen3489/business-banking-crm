/** Vendors: order a report on a deal, mark it received, and see the turnaround on the vendor list. */
import { strict as assert } from 'node:assert';
import { expect, journey, openFolded } from './support.ts';

function daysAgo(days: number): string {
  const date = new Date(Date.now() - days * 86_400_000);
  return date.toISOString().slice(0, 10);
}

function longDate(iso: string): string {
  const date = new Date(`${iso}T12:00:00Z`);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

journey('Vendors (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');
  await page.goto(`${env.origin}/deals?owner=`);
  await page
    .getByRole('link', { name: 'Foxglove Landscaping Conventional line of credit' })
    .click();
  await openFolded(page, 'Vendors');
  await expect(page.getByText('No vendors engaged')).toBeVisible();

  await page.locator('summary', { hasText: 'Add a vendor' }).click();
  const orderForm = page.locator('form[action$="/vendors"]');
  await orderForm
    .locator('select[name="vendorChoice"]')
    .selectOption({ label: 'Appraiser: Tri-County Appraisal Group' });
  await orderForm.locator('input[name="orderedOn"]').fill(daysAgo(6));
  await orderForm.locator('input[name="feeDollars"]').fill('1850');
  await orderForm.getByRole('button', { name: 'Add vendor' }).click();
  await expect(page.getByText('Tri-County Appraisal Group').first()).toBeVisible();
  await expect(page.getByText(/\$1,850(?!\.)/)).toBeVisible();

  await page.locator('summary', { hasText: 'Update' }).click();
  await page.locator('input[name="receivedOn"]').fill(daysAgo(0));
  await page.getByRole('button', { name: 'Mark received' }).click();
  await expect(page.getByText(`received ${longDate(daysAgo(0))}`)).toBeVisible();

  await page.goto(`${env.origin}/vendors`);
  const row = page.locator('tr', { hasText: 'Tri-County Appraisal Group' });
  await expect(row).toBeVisible();
  const cells = (await row.locator('td').allInnerTexts()).map((cell) => cell.trim());
  assert.equal(cells[4], '4', 'three seeded orders plus the new one');
  assert.match(cells[5] ?? '', /^\d+%$/, 'received on time');
  assert.match(cells[6] ?? '', /^\d+\.\d days$/, 'average turnaround');
  assertClean();
});

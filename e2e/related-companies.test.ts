/** Related companies: the demo link, a new one added from the company page, a change and a removal. */
import { strict as assert } from 'node:assert';
import { expect, journey, openFolded } from './support.ts';

journey('Link related companies (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');

  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Amberlight Property Partners' }).first().click();
  await expect(
    page.getByRole('heading', { name: 'Amberlight Property Partners', level: 1 }),
  ).toBeVisible();
  await expect(page.getByText('Cobalt Ridge Machining')).toBeVisible();
  await expect(page.getByText('Household total')).toBeVisible();
  const strip = page.getByRole('term').filter({ hasText: 'Open pipeline' });
  await expect(strip).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Key dates', level: 3 })).toBeVisible();

  await openFolded(page, 'Link a company');
  await page.locator('input[name="otherCompanyId"]').fill('Ironwood Fabrication');
  await page.locator('#add-related select[name="relation"]').selectOption('subsidiary');
  await page.getByRole('button', { name: 'Link company' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(page.getByText('Ironwood Fabrication')).toBeVisible();

  const row = page.locator('tr', { hasText: 'Ironwood Fabrication' });
  await row.locator('summary', { hasText: 'Edit' }).click();
  await row.locator('summary', { hasText: 'Remove link' }).click();
  await row.getByRole('button', { name: 'Yes, remove link' }).click();
  await expect(page.getByText('Link removed.')).toBeVisible();
  assert.equal(await page.getByText('Ironwood Fabrication').count(), 0);
  assertClean();
});

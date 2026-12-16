/** Banker on a loan: back to the borrower by the crumb, a task from the maturity date, balance update. */
import { expect, journey } from './support.ts';

journey('Loan record (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');

  await page.goto(`${env.origin}/loans?status=all&officer=`);
  await page.getByRole('link', { name: 'DL-1002', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Loan DL-1002', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Email borrower' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'People' })).toBeVisible();

  await page.locator('#task-maturity > summary').click();
  await page.locator('#task-maturity').getByRole('button', { name: 'Create task' }).click();
  await expect(page.getByText('Task added.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Loan DL-1002 matures' })).toBeVisible();

  await page.locator('#balance > summary').click();
  await page.locator('#balance input[name="currentBalanceDollars"]').fill('1500000');
  await page.locator('#balance').getByRole('button', { name: 'Save balance' }).click();
  await expect(page.getByText('Balance updated.')).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Cobalt Ridge Machining' })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Cobalt Ridge Machining', level: 1 }),
  ).toBeVisible();
  assertClean();
});

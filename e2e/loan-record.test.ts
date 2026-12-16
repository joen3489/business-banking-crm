/**
 * Banker on a loan: back to the borrower by the crumb, a task from the maturity date, balance
 * update, a tickler added and received, and a renewal deal started from the maturity.
 */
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

  await page.locator('#tickler > summary').click();
  await page.locator('#tickler select[name="kind"]').selectOption('rent_roll');
  await page.locator('#tickler select[name="frequency"]').selectOption('quarterly');
  await page.locator('#tickler').getByRole('button', { name: 'Add tickler' }).click();
  await expect(page.getByText('Tickler added.')).toBeVisible();
  const ticklers = page.locator('#sec-ticklers');
  await expect(ticklers.getByText('Rent roll')).toBeVisible();
  await ticklers.getByRole('button', { name: 'Mark received' }).first().click();
  await expect(page.getByText('Marked received. Recurring ticklers moved on.')).toBeVisible();

  const loanUrl = page.url().replace(/[?#].*$/, '');
  await page.getByRole('link', { name: 'Start renewal deal' }).click();
  await page.getByRole('button', { name: 'Create deal' }).click();
  await expect(
    page.getByRole('heading', { name: 'Renewal: Loan DL-1002', level: 1 }),
  ).toBeVisible();
  await page.goto(loanUrl);
  await expect(page.getByRole('link', { name: /Renewal in progress: / })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start renewal deal' })).toHaveCount(0);

  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Cobalt Ridge Machining' })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Cobalt Ridge Machining', level: 1 }),
  ).toBeVisible();
  assertClean();
});

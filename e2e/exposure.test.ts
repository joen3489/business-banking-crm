/**
 * Total exposure and concentration: Priya reads Cobalt's exposure and opens a line; Dana sets a
 * concentration limit; Marcus reads the flagged report.
 */
import { expect, journey, openFolded } from './support.ts';

journey('Total exposure and concentration', async (env) => {
  const priya = await env.signInAs('Priya Nair');
  await priya.page.goto(`${env.origin}/companies`);
  await priya.page.getByRole('link', { name: 'Cobalt Ridge Machining' }).first().click();
  const card = priya.page.locator('.card', { hasText: 'Total exposure' });
  await expect(card.getByText('Guaranties')).toBeVisible();
  await openFolded(priya.page, 'Show the');
  await expect(card.getByText('Shares guarantor: Gideon Marsh')).toBeVisible();
  await expect(card.getByText('Participation sold, our share 60.00%')).toBeVisible();
  await card.getByRole('link', { name: 'Loan DL-1003' }).click();
  await expect(priya.page.getByRole('heading', { name: 'Loan DL-1003', level: 1 })).toBeVisible();
  priya.assertClean();

  const dana = await env.signInAs('Dana Whitlock');
  await dana.page.goto(`${env.origin}/admin/concentration`);
  const row = dana.page.locator('tr', { hasText: 'Conventional lending' });
  await row.locator('input[name="limitDollars"]').fill('9000000');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(dana.page.getByText('Saved.')).toBeVisible();
  dana.assertClean();

  const marcus = await env.signInAs('Marcus Oyelaran');
  await marcus.page.goto(`${env.origin}/reports`);
  await marcus.page.getByRole('link', { name: 'Concentration' }).click();
  await expect(marcus.page.getByRole('heading', { name: 'By collateral type' })).toBeVisible();
  const family = marcus.page.locator('tr', { hasText: 'Conventional lending' });
  await expect(family.getByText('$9,000,000')).toBeVisible();
  marcus.assertClean();
});

/** Prospecting: a list, a company-only entry, its contact, and the deal made from a converted entry. */
import { expect, journey, openFolded } from './support.ts';

journey('Prospecting (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');

  await page.getByRole('link', { name: 'Prospecting lists', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Prospecting lists', level: 1 })).toBeVisible();
  await page.locator('summary', { hasText: 'New list' }).click();
  const newList = page.locator('form[action="/prospecting"]');
  await newList.locator('input[name="name"]').fill('Environmental firms to call');
  await newList.locator('textarea[name="description"]').fill('Consultancies near the lake');
  await newList.getByRole('button', { name: 'Create list' }).click();
  await expect(
    page.getByRole('heading', { name: 'Environmental firms to call', level: 1 }),
  ).toBeVisible();

  await page.goto(`${env.origin}/companies`);
  await page.getByLabel('Select Greenfield Environmental Services').check();
  await openFolded(page, 'Bulk actions on ticked rows');
  await page
    .getByLabel('Add the checked rows to')
    .selectOption({ label: 'Environmental firms to call' });
  await page.getByRole('button', { name: 'Add to prospect list' }).click();
  const row = page.locator('tr', { hasText: 'Greenfield Environmental Services' });
  await expect(row.getByText('No contact yet')).toBeVisible();

  await row.locator('summary', { hasText: 'Actions' }).click();
  await row.locator('summary', { hasText: 'Add contact' }).click();
  const contactForm = row.locator('form[action$="/contact"]');
  await contactForm.locator('input[name="firstName"]').fill('Imogen');
  await contactForm.locator('input[name="lastName"]').fill('Valderrama');
  await contactForm.locator('input[name="email"]').fill('imogen@greenfield-environmental.test');
  await contactForm.getByRole('button', { name: 'Add contact' }).click();
  const updated = page.locator('tr', { hasText: 'Imogen Valderrama' });
  await expect(updated).toBeVisible();
  await expect(updated.getByText('No contact yet')).toHaveCount(0);

  await updated.locator('form[action$="/status"] select').selectOption({ label: 'Converted' });
  await updated.getByRole('button', { name: 'Save', exact: true }).click();
  await page
    .locator('tr', { hasText: 'Imogen Valderrama' })
    .getByRole('link', { name: 'Create a deal' })
    .click();
  await expect(page.getByRole('heading', { name: /New deal/i, level: 1 })).toBeVisible();
  await expect(page.locator('input[name="companyId"][value]:not([value=""])')).toBeAttached();
  await page.locator('select[name="product"]').selectOption({ label: 'Term loan' });
  await page.locator('input[name="requestedAmountDollars"]').fill('250000');
  await page.getByRole('button', { name: 'Create deal' }).click();
  await expect(
    page.getByRole('heading', { name: 'Greenfield Environmental Services Term loan', level: 1 }),
  ).toBeVisible();
  await expect(page.getByText('Lead (stage 1 of 6)')).toBeVisible();
  await expect(page.getByText('$250,000', { exact: true }).first()).toBeVisible();
  assertClean();
});

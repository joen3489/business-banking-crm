/** Admin: a Tableau sync, an access review, a retention period, a choice, a required filterable custom field, federal holidays, users and branches. */
import { strict as assert } from 'node:assert';
import { expect, journey } from './support.ts';

journey('Admin (Dana)', async (env) => {
  const { page, assertClean } = await env.signInAs('Dana Whitlock');

  await page.goto(`${env.origin}/admin/products`);
  await expect(page.getByRole('heading', { name: 'Products', level: 1 })).toBeVisible();
  await page.locator('#add-product > summary').click();
  const addProduct = page.locator('form[action="/admin/products"]');
  await addProduct.locator('input[name="label"]').fill('Equipment leasing');
  await addProduct.locator('select[name="family"]').selectOption({ label: 'Conventional lending' });
  await addProduct.getByRole('button', { name: 'Add product' }).click();
  await expect(page.getByText('Equipment leasing')).toBeVisible();

  await page.goto(`${env.origin}/admin/custom-fields`);
  await expect(page.getByRole('heading', { name: 'Custom fields', level: 1 })).toBeVisible();
  await page.locator('#add-deal > summary').click();
  const addField = page.locator('form[action="/admin/custom-fields"]:has(input[value="deal"])');
  await addField.locator('input[name="label"]').fill('Fiscal review quarter');
  await addField.locator('select[name="kind"]').selectOption({ label: 'Text' });
  await addField.locator('input[name="required"]').check();
  await addField.locator('input[name="filterable"]').check();
  await addField.getByRole('button', { name: 'Add field' }).click();
  await expect(page.getByText('Fiscal review quarter')).toBeVisible();

  await page.goto(`${env.origin}/deals/new`);
  await expect(page.getByLabel('Fiscal review quarter')).toBeVisible();
  await page.locator('select[name="product"]').selectOption({ label: 'Equipment leasing' });
  await expect(page.getByLabel('SBA loan number (SBA lending only)')).toHaveCount(0);
  await page.locator('select[name="pipelineId"]').selectOption({ label: 'SBA lending' });
  await page.getByRole('button', { name: 'Show products and fields for this choice' }).click();
  await expect(page.getByLabel('SBA loan number (SBA lending only)')).toBeVisible();

  await page.goto(`${env.origin}/deals`);
  await expect(
    page.locator('form[method="get"]').getByLabel('Fiscal review quarter'),
  ).toBeVisible();

  await page.goto(`${env.origin}/reports/missing-fields`);
  await expect(page.getByText('Foxglove Landscaping Conventional line of credit')).toBeVisible();

  await page.goto(`${env.origin}/admin/holidays`);
  await expect(page.getByRole('heading', { name: 'Holidays', level: 1 })).toBeVisible();
  const year = String(new Date().getFullYear());
  await page.getByRole('button', { name: `Add US Federal Reserve holidays for ${year}` }).click();
  await expect(page.getByText(`${year}-12-25`)).toBeVisible();
  await expect(page.getByText('Christmas Day')).toBeVisible();

  await page.goto(`${env.origin}/admin/branches`);
  await page.locator('input[name="name"]').first().fill('Downtown');
  await page.getByRole('button', { name: 'Add branch' }).click();
  await expect(page.getByText('Downtown')).toBeVisible();

  await page.goto(`${env.origin}/admin/users`);
  await page
    .locator('tr', { hasText: 'priya.nair@cu-demo.test' })
    .getByRole('link', { name: 'Edit' })
    .click();
  await page.locator('select[name="branchId"]').selectOption({ label: 'Downtown' });
  await page.getByRole('button', { name: 'Set branch' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(page.getByText('Downtown').first()).toBeVisible();

  await page.goto(`${env.origin}/admin/access-review`);
  await expect(page.getByRole('heading', { name: 'Access review', level: 1 })).toBeVisible();
  await page.locator('textarea[name="note"]').fill('Quarterly check');
  await page.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(page.getByText('Reviewed by Dana Whitlock, on')).toBeVisible();
  await page.goto(`${env.origin}/admin/access`);
  await page
    .locator('select[name="loggedMailMonths"]')
    .selectOption({ label: '2 years (24 months)' });
  await page.getByRole('button', { name: 'Save retention schedule' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await page.goto(`${env.origin}/admin/tableau`);
  await expect(page.getByRole('heading', { name: 'Tableau', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Commercial book of business' }).first().click();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByText('Unmatched').first()).toBeVisible();
  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Cobalt Ridge Machining' }).first().click();
  await expect(page.getByText('Book of business (Tableau)')).toBeVisible();
  await expect(page.getByText('Managed by Tableau').first()).toBeVisible();

  await page.goto(`${env.origin}/admin/tableau`);
  await page.getByRole('link', { name: 'Drift report' }).click();
  await expect(page.getByRole('heading', { name: 'Tableau drift', level: 1 })).toBeVisible();
  const mismatch = page.locator('tr', { hasText: 'Cobalt Ridge Machining' });
  await expect(mismatch.filter({ hasText: 'Tom Reyes' })).toBeVisible();
  await expect(mismatch.filter({ hasText: 'Priya Nair' })).toBeVisible();
  await page.goto(`${env.origin}/reports/book-of-business`);
  await expect(page.getByRole('heading', { name: 'Book of business', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Tom Reyes' }).first().click();
  await expect(page.getByText('Clients of Tom Reyes')).toBeVisible();
  // Merge the consultant's duplicate pair by hand, then undo.
  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Possible duplicates' }).click();
  await expect(page.getByRole('heading', { name: 'Possible duplicates', level: 1 })).toBeVisible();
  const copy = page.locator('tr', { hasText: 'Harborview Marine Supply LLC' });
  await copy.getByRole('link', { name: 'Merge into…' }).click();
  // The picker offers the twin from the same duplicate group, already chosen.
  const twin = page.getByRole('radio', { name: 'Harborview Marine Supply, LLC' });
  assert.equal(await twin.isChecked(), true, 'the twin is chosen');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Choose what to keep')).toBeVisible();
  await expect(page.getByText('Moves to the kept record')).toBeVisible();
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByText('was merged into Harborview Marine Supply, LLC')).toBeVisible();
  await expect(page.getByText('Renata Okafor').first()).toBeVisible();
  await page.getByRole('button', { name: 'Undo merge' }).click();
  await expect(page.getByText('Merge undone')).toBeVisible();
  assertClean();
});

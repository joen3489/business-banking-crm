/** Manager: reassign a deal, read the boards and reports, save a report, open Missing required fields. */
import { expect, journey } from './support.ts';

journey('Manager (Marcus)', async (env) => {
  const { page, assertClean } = await env.signInAs('Marcus Oyelaran');

  await expect(page.getByText('Team pipeline')).toBeVisible();
  await page.getByRole('link', { name: 'Deals', exact: true }).first().click();
  await page.getByRole('link', { name: 'Foxglove Landscaping Line of credit' }).click();
  await expect(page.getByText('Priya Nair').first()).toBeVisible();
  const ownerForm = page.locator('form[action$="/owner"]');
  await ownerForm.locator('input[name="ownerId"]').fill('Tom Reyes');
  await ownerForm.getByRole('button', { name: 'Set owner' }).click();
  await expect(page.getByText('Owner: Priya Nair → Tom Reyes')).toBeVisible();

  await page.getByRole('link', { name: 'Pipeline boards' }).first().click();
  await expect(page.getByRole('heading', { name: 'Boards', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'SBA lending' })).toBeVisible();
  await expect(page.getByText('Foxglove Landscaping Line of credit')).toBeVisible();

  await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Reports', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Pipeline', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pipeline', level: 1 })).toBeVisible();
  await page.goto(`${env.origin}/reports/activity`);
  await expect(page.getByRole('heading', { name: 'Banker activity', level: 1 })).toBeVisible();
  await expect(page.getByText('Priya Nair').first()).toBeVisible();

  await page.goto(`${env.origin}/reports/builder`);
  await page.locator('input[name="col"][value="name"]').check();
  await page.locator('input[name="col"][value="stage"]').check();
  await page.locator('input[name="col"][value="owner"]').check();
  await page.locator('select[name="f0field"]').selectOption({ label: 'Status' });
  await page.getByRole('button', { name: 'Preview' }).click();
  await page.locator('select[name="f0value"]').selectOption({ label: 'Open' });
  await page.getByRole('button', { name: 'Preview' }).click();
  const previewRows = page.locator('main table tbody tr', {
    hasText: 'Foxglove Landscaping Line of credit',
  });
  await expect(previewRows).toBeVisible();
  await expect(previewRows.getByText('Tom Reyes')).toBeVisible();

  const saveForm = page.locator('form[action="/reports/saved"]');
  await saveForm.locator('input[name="name"]').fill('Open deals by owner');
  await saveForm.locator('input[name="shared"]').check();
  await saveForm.getByRole('button', { name: 'Save report' }).click();
  await page.goto(`${env.origin}/reports`);
  await page.getByRole('link', { name: 'Open deals by owner' }).click();
  await expect(page.getByText('Foxglove Landscaping Line of credit')).toBeVisible();

  await page.goto(`${env.origin}/reports/missing-fields`);
  await expect(
    page.getByRole('heading', { name: 'Missing required fields', level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByText('This record type has no required custom fields.').first(),
  ).toBeVisible();

  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Cobalt Ridge Machining' }).first().click();
  await expect(page.getByRole('heading', { name: 'Business profile' })).toBeVisible();
  await expect(page.getByText('Apollo is sent: name "Cobalt Ridge Machining"')).toBeVisible();
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('Apollo says').first()).toBeVisible();
  const accept = page.getByRole('button', { name: 'Accept' });
  await expect(accept.first()).toBeVisible();
  const before = await accept.count();
  await accept.first().click();
  await expect(page.getByRole('heading', { name: 'Business profile' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept' })).toHaveCount(before - 1);

  assertClean();
});

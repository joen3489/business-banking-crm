/** Manager: a stage's task list on Settings, Pipelines, then a deal moved in opens its tasks. */
import type { Locator, Page } from 'playwright';
import { expect, journey } from './support.ts';

/** `STAGE_TASK_SHOTS=<folder>` keeps screenshots of the pages at 1440 and 393 pixels. */
async function shoot(page: Page, name: string, part?: Locator): Promise<void> {
  const folder = process.env.STAGE_TASK_SHOTS;
  if (!folder) {
    return;
  }
  for (const width of [1440, 393]) {
    await page.setViewportSize({ width, height: 900 });
    const path = `${folder}/${name}-${width}.png`;
    await (part ? part.screenshot({ path }) : page.screenshot({ path, fullPage: true }));
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

journey('Manager stage tasks (Marcus)', async (env) => {
  const { page, assertClean } = await env.signInAs('Marcus Oyelaran');

  await page.goto(`${env.origin}/admin/pipelines`);
  const sba = page.locator('section.card', { hasText: 'SBA lending' }).first();
  const underwriting = sba.locator('tr', { hasText: 'Underwriting' }).first();
  await underwriting.locator('summary', { hasText: 'Tasks opened on entering this stage' }).click();
  await expect(underwriting.getByText('Order the appraisal')).toBeVisible();
  const add = underwriting.locator('form[action$="/tasks"]');
  await add.locator('input[name="title"]').fill('Request the business debt schedule');
  await add.locator('select[name="taskType"]').selectOption('document_request');
  await add.locator('input[name="dueBusinessDays"]').fill('4');
  await add.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  const reopened = page.locator('details[open]', { hasText: 'Request the business debt schedule' });
  await expect(reopened.getByText('Document request · due in 4 business days')).toBeVisible();
  await shoot(page, 'pipeline-stage-tasks', reopened);

  await page.getByRole('link', { name: 'Deals', exact: true }).first().click();
  await page.getByRole('link', { name: 'Kestrel Auto Repair SBA 7(a)' }).click();
  await page.getByRole('button', { name: 'Move to Underwriting' }).first().click();
  await expect(page.getByText('Opened task: Order the appraisal')).toBeVisible();
  await expect(page.getByText('Opened task: Request the business debt schedule')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Order the appraisal' }).first()).toBeVisible();
  await shoot(page, 'deal-opened-tasks');

  await page.getByRole('link', { name: 'Order the appraisal' }).first().click();
  await expect(page.getByText('The deal entering Underwriting')).toBeVisible();
  await expect(page.getByText('Priya Nair').first()).toBeVisible();
  await shoot(page, 'task-from-stage');
  assertClean();
});

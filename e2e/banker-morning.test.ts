/** Banker morning: Today, a deal, a call, a task, a stage move, Outlook, a template email, a sequence. */
import { strict as assert } from 'node:assert';
import { expect, journey, openFolded } from './support.ts';

journey('Banker morning (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');

  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await expect(page.getByText('Welcome, Priya Nair')).toBeVisible();
  await expect(page.getByText('Weighted pipeline')).toBeVisible();
  await expect(page.getByText('Thank Okafor and Lindqvist CPAs')).toBeVisible();
  await expect(page.getByText(/Prospects to contact today \(\d+\)/)).toBeVisible();
  await expect(page.getByText('This week and this month')).toBeVisible();
  await page.locator('.b-stuck').getByRole('link', { name: 'Set next step' }).first().click();
  await expect(page.locator('details#edit[open] input[name="nextStep"]')).toBeVisible();
  await page.goto(new URL('/', page.url()).toString());

  await page.getByRole('link', { name: 'Deals', exact: true }).first().click();
  await page
    .getByRole('link', { name: 'Foxglove Landscaping Conventional line of credit' })
    .click();
  await expect(
    page.getByRole('heading', {
      name: 'Foxglove Landscaping Conventional line of credit',
      level: 1,
    }),
  ).toBeVisible();
  await expect(page.getByText('Lead (stage 1 of 6)')).toBeVisible();

  // The deal's bar holds Log a call; it opens the timeline's call form.
  await page.getByRole('link', { name: 'Log a call' }).click();
  const callForm = page.locator('form[action="/activities/log/call"]');
  await callForm.locator('input[name="subject"]').fill('Seasonal inventory call');
  await callForm.locator('select[name="direction"]').selectOption({ label: 'Outbound' });
  await callForm.locator('select[name="callOutcome"]').selectOption({ label: 'Connected' });
  await callForm.locator('input[name="durationMinutes"]').fill('15');
  await callForm.locator('textarea[name="body"]').fill('Wants a line for seasonal inventory');
  await callForm.locator('select[name="followUpWhen"]').selectOption({ label: 'Next week' });
  await callForm.getByRole('button', { name: 'Log call' }).click();
  await expect(page.getByText('Seasonal inventory call', { exact: true })).toBeVisible();
  await expect(page.getByText('Follow up: Seasonal inventory call', { exact: true })).toBeVisible();

  await openFolded(page, 'Add a task');
  const taskForm = page.locator('form[action="/tasks"]');
  await taskForm.locator('input[name="title"]').fill('Collect two years of tax returns');
  await taskForm.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByText('Collect two years of tax returns', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Move to Discovery' }).click();
  await expect(page.getByText('Discovery (stage 2 of 6)')).toBeVisible();
  await page.getByRole('button', { name: 'Move to Application' }).click();
  await expect(page.getByText('Application (stage 3 of 6)')).toBeVisible();
  const foxglove = page.url();

  await page.goto(`${env.origin}/me/outlook`);
  await expect(page.getByText('Your Outlook mailbox is not connected.')).toBeVisible();
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  await expect(page.getByText('Left out in the last 14 days')).toBeVisible();

  await page.goto(`${env.origin}/deals?owner=`);
  await page.getByRole('link', { name: 'Cobalt Ridge Machining Equipment' }).click();
  await expect(page.getByText('Logged from Outlook').first()).toBeVisible();
  const cobalt = page.url();

  await page.goto(`${cobalt}/email`);
  await page.getByLabel('Template').selectOption({ label: 'Document request' });
  await page.getByRole('button', { name: 'Apply template' }).click();
  const subject = await page.getByLabel('Subject').inputValue();
  assert.ok(subject.length > 0, 'the template fills the subject');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Sent from the CRM').first()).toBeVisible();

  await page.goto(foxglove);
  await openFolded(page, 'Enroll people on this deal');
  const enrollForm = page.locator('form[action="/sequences/enroll/preview"]');
  await enrollForm
    .locator('select[name="sequenceId"]')
    .selectOption({ label: 'Broker intro, 3 touches' });
  await enrollForm.getByRole('button', { name: 'Preview enrollment' }).click();
  await expect(page.getByRole('heading', { name: 'Enroll in a sequence', level: 1 })).toBeVisible();
  await expect(page.getByText('Will be enrolled')).toBeVisible();
  await page.getByRole('button', { name: 'Enroll 1 person' }).click();
  await expect(
    page.getByRole('heading', { name: 'Broker intro, 3 touches', level: 1 }),
  ).toBeVisible();
  await expect(page.getByText('tessa.moriarty@foxglove-landscaping.test')).toBeVisible();
  await expect(page.getByText('0 of 3 sent')).toBeVisible();

  await page.goto(`${env.origin}/me/digest`);
  await expect(page.getByText('Demo: digests are shown here instead of sent.')).toBeVisible();
  const tick = page.getByLabel('Email me this digest every weekday morning');
  assert.equal(await tick.isChecked(), false, 'off by default');
  await tick.check();
  await page.getByLabel(/Send it at/).selectOption('8');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  assert.equal(await tick.isChecked(), true);
  assertClean();
});

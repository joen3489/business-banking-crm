/** Manager: reassign a deal, read the boards and reports, save a report, open Missing required fields. */
import { expect, journey, openFolded } from './support.ts';

journey('Manager (Marcus)', async (env) => {
  const { page, assertClean } = await env.signInAs('Marcus Oyelaran');

  await expect(page.getByText('Team pipeline')).toBeVisible();
  await expect(page.getByText('Team key dates')).toBeVisible();
  const scope = page.locator('.scope-switch');
  await scope.getByRole('link', { name: 'Mine' }).click();
  await expect(page.getByText('Overdue tasks')).toBeVisible();
  await scope.getByRole('link', { name: 'Team' }).click();
  await expect(page.getByText('Calls this week')).toBeVisible();
  await page.getByRole('link', { name: 'Deals', exact: true }).first().click();
  await page
    .getByRole('link', { name: 'Foxglove Landscaping Conventional line of credit' })
    .click();
  await expect(page.getByText('Priya Nair').first()).toBeVisible();
  const ownerForm = page.locator('form[action$="/owner"]');
  await ownerForm.locator('input[name="ownerId"]').fill('Tom Reyes');
  await ownerForm.getByRole('button', { name: 'Set owner' }).click();
  await expect(page.getByText('Owner: Priya Nair → Tom Reyes')).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Boards', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Boards', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'SBA lending' })).toBeVisible();
  await expect(
    page.locator('main').getByText('Foxglove Landscaping Conventional line of credit'),
  ).toBeVisible();
  const foxgloveCard = page.locator('.board-card', { hasText: 'Foxglove Landscaping' });
  await foxgloveCard.getByRole('button', { name: 'Next stage ›' }).click();
  await expect(
    page.getByText('Moved Foxglove Landscaping Conventional line of credit to Discovery'),
  ).toBeVisible();
  await page.locator('.board-notice').getByRole('button', { name: 'Undo' }).click();
  await expect(
    page.getByText('Moved Foxglove Landscaping Conventional line of credit back to Lead'),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Reports', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Pipeline', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pipeline', level: 1 })).toBeVisible();
  await page.goto(`${env.origin}/reports/activity`);
  await expect(page.getByRole('heading', { name: 'Banker activity', level: 1 })).toBeVisible();
  await expect(page.getByText('Priya Nair').first()).toBeVisible();

  await expect(page.locator('figure.chart svg title').first()).toBeAttached();

  await page.goto(`${env.origin}/goals/grid?period=month`);
  const callsCell = page.locator('input[name^="cell|user:"][name$="|calls"]').first();
  await callsCell.fill('37');
  await page.getByRole('button', { name: 'Save targets' }).click();
  await expect(page.getByText(/Saved\. 1 target changed/)).toBeVisible();
  await expect(page.locator('input[name^="cell|user:"][name$="|calls"]').first()).toBeVisible();
  await page.goto(`${env.origin}/reports/summary`);
  await expect(page.getByRole('heading', { name: 'Executive summary', level: 1 })).toBeVisible();
  await expect(page.getByText('Top 10 open deals')).toBeVisible();
  await expect(page.locator('figure.chart svg')).toHaveCount(2);

  await page.goto(`${env.origin}/reports/builder`);
  await page.locator('input[name="col"][value="name"]').check();
  await page.locator('input[name="col"][value="stage"]').check();
  await page.locator('input[name="col"][value="owner"]').check();
  await page.locator('select[name="f0field"]').selectOption({ label: 'Status' });
  await page.getByRole('button', { name: 'Preview' }).click();
  await page.locator('select[name="f0value"]').selectOption({ label: 'Open' });
  await page.getByRole('button', { name: 'Preview' }).click();
  const previewRows = page.locator('main table tbody tr', {
    hasText: 'Foxglove Landscaping Conventional line of credit',
  });
  await expect(previewRows).toBeVisible();
  await expect(previewRows.getByText('Tom Reyes')).toBeVisible();

  const saveForm = page.locator('form[action="/reports/saved"]');
  await saveForm.locator('input[name="name"]').fill('Open deals by owner');
  await saveForm.locator('input[name="shared"]').check();
  await saveForm.getByRole('button', { name: 'Save report' }).click();
  await page.goto(`${env.origin}/reports`);
  await page.getByRole('link', { name: 'Open deals by owner' }).click();
  await expect(
    page.locator('main').getByText('Foxglove Landscaping Conventional line of credit'),
  ).toBeVisible();

  await page.goto(`${env.origin}/reports/missing-fields`);
  await expect(
    page.getByRole('heading', { name: 'Missing required fields', level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByText('This record type has no required custom fields.').first(),
  ).toBeVisible();

  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Cobalt Ridge Machining' }).first().click();
  await openFolded(page, 'Business profile lookup');
  await expect(page.getByText('Apollo is sent: name "Cobalt Ridge Machining"')).toBeVisible();
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('Apollo says').first()).toBeVisible();
  const accept = page.getByRole('button', { name: 'Accept' });
  await expect(accept.first()).toBeVisible();
  const before = await accept.count();
  await accept.first().click();
  await expect(page.getByRole('button', { name: 'Accept' })).toHaveCount(before - 1);

  await page.getByLabel(/People \(Apollo/).check();
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('Found by Apollo, not yet met').first()).toBeVisible();
  await page.getByRole('link', { name: 'Riley Testcase' }).click();
  await expect(page.getByRole('heading', { name: 'Found by Apollo' })).toBeVisible();
  const riley = page.url();

  await page.goto(`${env.origin}/me/outlook`);
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  await expect(page.getByText('Left out in the last 14 days')).toBeVisible();

  const enrollOn = async (url: string) => {
    await page.goto(url);
    const form = page.locator('form[action="/sequences/enroll/preview"]');
    if (!(await form.locator('select[name="sequenceId"]').isVisible())) {
      await openFolded(page, 'Sequences');
    }
    await form
      .locator('select[name="sequenceId"]')
      .selectOption({ label: 'Broker intro, 3 touches' });
    await form.getByRole('button', { name: 'Preview enrollment' }).click();
  };
  await enrollOn(riley);
  await expect(page.getByText(/found by Apollo and has not been met/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Enroll \d/ })).toHaveCount(0);

  await page.goto(riley);
  await page.getByText('Record a business purpose', { exact: true }).click();
  await page
    .getByLabel(/Why we are contacting them/)
    .fill('Referred by the owner to discuss a treasury management review');
  await page.getByRole('button', { name: 'Save purpose' }).click();
  await expect(page.getByText(/Business purpose recorded by Marcus Oyelaran/)).toBeVisible();
  await enrollOn(riley);
  await expect(page.getByText('Will be enrolled')).toBeVisible();
  await page.getByRole('button', { name: 'Enroll 1 person' }).click();
  await expect(
    page.getByRole('heading', { name: 'Broker intro, 3 touches', level: 1 }),
  ).toBeVisible();

  await page.goto(`${env.origin}/admin/audit`);
  await expect(page.getByRole('heading', { name: 'Audit report', level: 1 })).toBeVisible();
  await expect(page.getByRole('cell', { name: "Moved a deal's stage" }).first()).toBeVisible();
  await page.goto(`${env.origin}/admin/audit?view=views`);
  await expect(page.getByRole('cell', { name: 'Opened the page' }).first()).toBeVisible();

  assertClean();
});

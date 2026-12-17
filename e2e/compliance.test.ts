/** Do not email, a deal lost to a named lender and a call logged from a call report template. */
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/R2-F4B';
const PHONE = {
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
const DESKTOP = { viewport: { width: 1440, height: 900 } };

journey(
  'Do not email, lost to a lender and a call report template (Priya, Marcus)',
  async (env) => {
    mkdirSync(SHOTS, { recursive: true });
    const { page, assertClean } = await env.signInAs('Priya Nair');
    await page.goto(`${env.origin}/me/outlook`);
    await page.getByRole('button', { name: 'Connect Outlook' }).click();
    await expect(page.getByText('Left out in the last 14 days')).toBeVisible();

    await page.goto(`${env.origin}/companies`);
    await page.getByRole('link', { name: 'Larkspur Dental Group' }).first().click();
    await page.getByRole('link', { name: 'Wes Tillman' }).first().click();
    await expect(page.getByText('Do not email', { exact: true })).toBeVisible();
    await expect(page.getByText('Marked Do not email by Priya Nair')).toBeVisible();
    await page.goto(`${page.url()}/email`);
    await expect(page.getByText('Wes Tillman is marked Do not email.')).toBeVisible();

    await page.goto(`${env.origin}/companies`);
    await page.getByRole('link', { name: 'Brindle Creek Bakery' }).first().click();
    const company = page.url();
    await page.goto(`${company}?add=log-call`);
    await page
      .locator('select[name="template"]')
      .first()
      .selectOption({ label: 'Prospect discovery' });
    await page.getByRole('button', { name: 'Use template' }).first().click();
    const notes = page.locator('#log-call textarea[name="body"]');
    assert.match(await notes.inputValue(), /^Business overview:/);
    await notes.fill((await notes.inputValue()).replace('Needs:\n', 'Needs:\nA line of credit.\n'));
    await page.locator('#log-call input[name="subject"]').fill('Discovery call');
    await page.locator('#log-call').getByRole('button', { name: 'Log call' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await expect(page.getByText('Discovery call').first()).toBeVisible();
    assert.ok(page.url().startsWith(company));

    await page.goto(`${env.origin}/deals?status=open`);
    await page.locator('table a[href^="/deals/"]').first().click();
    await page.goto(`${page.url().split('?')[0]}/lose`);
    await page.locator('select[name="lostReason"]').selectOption('chose_another_lender');
    await page.locator('select[name="lostCompetitor"]').selectOption({ label: 'Regional Bank A' });
    await page.getByRole('button', { name: 'Mark lost' }).click();
    await expect(page.getByText('Lost to')).toBeVisible();
    assertClean();

    const manager = await env.signInAs('Marcus');
    await manager.page.goto(`${env.origin}/reports/conversion?from=2000-01-01&to=2099-12-31`);
    await expect(manager.page.getByText('Lost to another lender, by lender')).toBeVisible();
    await expect(manager.page.getByRole('cell', { name: 'Regional Bank A' })).toBeVisible();
    await manager.page.goto(`${env.origin}/reports/activity`);
    await expect(manager.page.getByText('Calls and meetings by type')).toBeVisible();
    manager.assertClean();
  },
);

for (const [label, options] of [
  ['phone-393', PHONE],
  ['desktop-1440', DESKTOP],
] as const) {
  journey(`Compliance pages at ${label}`, async (env) => {
    mkdirSync(SHOTS, { recursive: true });
    const { page, assertClean } = await env.signInAs('Priya Nair', options);
    await page.goto(`${env.origin}/me/outlook`);
    await page.getByRole('button', { name: 'Connect Outlook' }).click();
    await expect(page.getByText('Left out in the last 14 days')).toBeVisible();
    await page.goto(`${env.origin}/companies`);
    await page.getByRole('link', { name: 'Larkspur Dental Group' }).first().click();
    await page.getByRole('link', { name: 'Wes Tillman' }).first().click();
    const contact = page.url();
    await page.screenshot({ path: `${SHOTS}/contact-do-not-email-${label}.png`, fullPage: true });
    await page.goto(`${contact}/email`);
    await page.screenshot({ path: `${SHOTS}/compose-warning-${label}.png`, fullPage: true });
    await page.goto(`${env.origin}/companies`);
    await page.getByRole('link', { name: 'Brindle Creek Bakery' }).first().click();
    const template = page.locator('select[name="template"]').first();
    const id = await template
      .locator('option', { hasText: 'Prospect discovery' })
      .getAttribute('value');
    await page.goto(`${page.url().split('?')[0]}?template=${id}&add=log-call#log-call`);
    await page.screenshot({ path: `${SHOTS}/log-call-template-${label}.png`, fullPage: true });
    await page.goto(`${env.origin}/activities/new?kind=call&template=${id}`);
    await page.screenshot({ path: `${SHOTS}/quick-log-template-${label}.png`, fullPage: true });
    await page.goto(`${env.origin}/deals?status=open`);
    await page.locator('table a[href^="/deals/"]').first().click();
    await page.goto(`${page.url().split('?')[0]}/lose`);
    await page.screenshot({ path: `${SHOTS}/lose-${label}.png`, fullPage: true });
    assertClean();

    const manager = await env.signInAs('Marcus', options);
    await manager.page.goto(`${env.origin}/admin/call-templates`);
    await manager.page.screenshot({ path: `${SHOTS}/call-templates-${label}.png`, fullPage: true });
    await manager.page.goto(`${env.origin}/reports/conversion?from=2000-01-01&to=2099-12-31`);
    await manager.page.screenshot({ path: `${SHOTS}/conversion-${label}.png`, fullPage: true });
    await manager.page.goto(`${env.origin}/reports/activity`);
    await manager.page.screenshot({ path: `${SHOTS}/activity-${label}.png`, fullPage: true });
    manager.assertClean();
  });
}

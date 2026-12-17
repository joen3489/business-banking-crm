/** After the meeting on the phone: Today, one sheet, one Save, a person added, Undo. At 393px wide. */
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import type { Page } from 'playwright';
import { IPHONE_17, expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/g1-after-meeting';
const PHONE_393 = { ...IPHONE_17, viewport: { width: 393, height: 852 } };

/** Counts every tap, so the journey can say how many a banker needs. */
function counter() {
  let taps = 0;
  return {
    taps: () => taps,
    tap: async (target: ReturnType<Page['locator']>) => {
      taps += 1;
      await target.tap();
    },
  };
}

async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}

async function assertFits(page: Page, where: string): Promise<void> {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(wide, false, `${where} scrolls sideways`);
}

/** On a phone every fact's value sits right under its label, however tall the row beside it. */
async function assertLabelsHoldValues(page: Page): Promise<void> {
  const gaps = await page.locator('dl.summary > div').evaluateAll((rows) =>
    rows.map((row) => {
      const label = row.querySelector('dt')?.getBoundingClientRect();
      const value = row.querySelector('dd')?.getBoundingClientRect();
      return {
        text: row.textContent?.trim().slice(0, 30) ?? '',
        gap: (value?.top ?? 0) - (label?.bottom ?? 0),
      };
    }),
  );
  for (const { text, gap } of gaps) {
    assert.ok(gap < 12, `"${text}" has its value ${Math.round(gap)}px below its label`);
  }
}

journey('after the meeting on the phone (Priya, 393px)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair', PHONE_393);
  await page.goto(`${env.origin}/me/outlook`);
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  await expect(page.getByText('Left out in the last 14 days')).toBeVisible();
  await page.goto(`${env.origin}/`);
  await shot(page, '01-today');

  const phone = counter();
  const row = page.locator('li', { hasText: 'Equipment financing review' }).first();
  await phone.tap(row.getByRole('link', { name: 'Log it' }));
  await expect(page.getByRole('heading', { name: 'After the meeting', level: 1 })).toBeVisible();
  await assertFits(page, 'the After the meeting sheet');
  await shot(page, '02-sheet-top');

  await phone.tap(page.getByLabel('Notes', { exact: true }));
  await page
    .getByLabel('Notes', { exact: true })
    .fill('Walked the floor. They want a second press by spring.');
  const move = page.getByLabel(/Move to /);
  if ((await move.count()) > 0) {
    await phone.tap(move);
  }
  await phone.tap(page.locator('summary', { hasText: 'Someone new you met' }));
  await phone.tap(page.getByLabel('First name', { exact: true }));
  await page.getByLabel('First name', { exact: true }).fill('Sandra');
  await page.getByLabel('Last name', { exact: true }).fill('Lowell');
  await page.getByLabel('Title', { exact: true }).fill('CFO');
  await page.getByLabel('Email', { exact: true }).fill('sandra.lowell@example.test');
  await shot(page, '03-sheet-filled', true);

  await phone.tap(page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByText(/Saved\.\s*Follow-up due/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  await assertFits(page, 'the deal after saving');
  await shot(page, '04-saved-on-the-deal');
  await expect(page.locator('.deal-people a', { hasText: 'Sandra Lowell' })).toBeVisible();
  console.log(`after the meeting: ${phone.taps()} taps from Today to Saved`);
  assert.ok(phone.taps() <= 8, `${phone.taps()} taps is too many`);

  await page.goto(`${env.origin}/activities`);
  await expect(page.getByText('Equipment financing review').first()).toBeVisible();
  await page.goBack();
  await page.getByRole('button', { name: 'Undo' }).tap();
  await expect(page.getByText('Undone.')).toBeVisible();
  await shot(page, '05-undone');
  assertClean();
});

journey('the meeting page, deal and prep sheet offer the sheet at 393px (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair', PHONE_393);
  await page.goto(`${env.origin}/me/outlook`);
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  await expect(page.getByText('Left out in the last 14 days')).toBeVisible();
  await page.goto(`${env.origin}/activities?kind=meeting`);
  await page.getByRole('link', { name: 'Annual relationship review' }).first().click();
  await expect(page.getByText('From your Outlook calendar')).toBeVisible();
  await shot(page, '06-meeting-page');
  await page.getByRole('link', { name: 'Add notes and follow-up' }).tap();
  await expect(page.getByRole('heading', { name: 'After the meeting', level: 1 })).toBeVisible();

  await page.goto(`${env.origin}/`);
  const upcoming = page.locator('li', { hasText: 'Fleet financing term sheet' }).first();
  await upcoming.getByRole('link', { name: 'Prep' }).tap();
  await expect(page.getByText('Address')).toBeVisible();
  await expect(page.locator('a[href^="https://maps.apple.com/?q="]').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Log this meeting' })).toBeVisible();
  await assertFits(page, 'the prep sheet');
  await assertLabelsHoldValues(page);
  await shot(page, '07-prep-sheet', true);
  assertClean();
});

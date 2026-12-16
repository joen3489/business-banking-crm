import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { tableauSource } from '../src/http/pages/prep-facts.ts';
import { balanceDiffers } from '../src/tableau/loan-diff.ts';
import { PRIYA, syncAll, table } from './tableau-report-kit.ts';
import {
  LOAN_HEADER,
  LOAN_VIEW,
  companyOfMember,
  scalar,
  setup,
  sync,
  userId,
} from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

type App = Awaited<ReturnType<typeof startApp>>;

async function withApp(run: (demo: Demo, app: App) => Promise<void>) {
  const demo = setup();
  const app = await startApp(demo);
  try {
    await run(demo, app);
  } finally {
    app.close();
  }
}

const loanRow = (number: string, balance: string, maturity: string) =>
  `${number},x,Priya Nair,"${balance}",2,${maturity}`;

const csvRows = async (app: App, who: string, path: string) =>
  table(await (await app.get(await app.signIn(who), path)).text());

function loanId(demo: Demo, number: string): string {
  return String(scalar(demo.db, 'SELECT id FROM loans WHERE loan_number = ?', number));
}

/** DL-1002's CRM balance and maturity, and a loan report that disagrees on both. */
async function syncDisagreement(demo: Demo): Promise<void> {
  const crm = demo.db
    .prepare(
      'SELECT current_balance_cents AS cents, maturity_on AS maturity FROM loans WHERE loan_number = ?',
    )
    .get('DL-1003') as { cents: number; maturity: string };
  demo.db
    .prepare('UPDATE loans SET maturity_on = ? WHERE loan_number = ?')
    .run(addDays(configuredToday(), 40), 'DL-1002');
  const later = addDays(configuredToday(), 300);
  const close = `$${((crm.cents + 50) / 100).toFixed(2)}`;
  const rows = [loanRow('DL-1002', '$515,000.00', later), loanRow('DL-1003', close, crm.maturity)];
  await sync(demo, demo.bookId);
  await sync(demo, demo.loanId, { [LOAN_VIEW]: [LOAN_HEADER, ...rows].join('\n') });
}

test('the balance rule: more than $1 and more than 0.5 percent', () => {
  assert.equal(balanceDiffers(100_000_000, 100_400_000), false);
  assert.equal(balanceDiffers(100_000_000, 100_600_000), true);
  assert.equal(balanceDiffers(10_000, 10_090), false);
  assert.equal(balanceDiffers(10_000, 10_200), true);
  assert.equal(balanceDiffers(0, 0), false);
});

test('a source line names the feed and the date', () => {
  assert.equal(
    tableauSource('Loan portfolio', '2026-12-12T10:00:00Z'),
    'Tableau loan portfolio, as of Dec 12, 2026',
  );
});

test('Book of business labels each Tableau column with its feed, shows a legend and shows real figures', async () => {
  await withApp(async (demo, app) => {
    await syncAll(demo);
    const dana = await app.signIn('dana');
    const page = await (await app.get(dana, '/reports/book-of-business')).text();
    assert.match(page, /Tableau columns come from Commercial book of business \(as of /);
    assert.match(page, /Loan portfolio \(as of [A-Z][a-z]{2} \d{1,2}, \d{4}\)/);
    assert.match(page, /<small class="header-note">Loan portfolio<\/small>/);
    assert.match(page, /Open deals on their clients/);
    assert.match(page, /team pipeline counts deals by deal owner/);
    const rows = table(await (await app.get(dana, '/reports/book-of-business.csv')).text());
    const deposits = rows.reduce(
      (sum, row) => sum + Number(row['Commercial book of business: Total deposits']),
      0,
    );
    assert.ok(deposits > 0);
    assert.ok(rows.some((row) => Number(row['Loan portfolio: Outstanding balance']) > 0));
  });
});

test('the demo maps Priya Nair and Tom Reyes, so the drift report does not call them unknown', async () => {
  await withApp(async (demo, app) => {
    await sync(demo, demo.loanId);
    const unmapped = await csvRows(app, 'dana', '/reports/tableau-drift.csv?section=unmapped');
    const values = unmapped.map((row) => row['Value in the report']);
    assert.ok(!values.includes('Priya Nair'));
    assert.ok(!values.includes('Tom Reyes'));
  });
});

test('Map to <name>? appears only for a unique exact match, and nothing maps until it is clicked', async () => {
  await withApp(async (demo, app) => {
    await sync(demo, demo.loanId);
    demo.db.prepare('DELETE FROM tableau_rm_map').run();
    demo.db.prepare('UPDATE tableau_rows SET rm_user_id = NULL WHERE rm_value IS NOT NULL').run();
    demo.db
      .prepare("UPDATE tableau_rows SET rm_value = ' TOM  Reyes' WHERE rm_value = 'Tom Reyes'")
      .run();
    demo.db
      .prepare("UPDATE tableau_rows SET rm_value = 'tom reyes ' WHERE key_text = 'DL-1001'")
      .run();
    demo.db.prepare("UPDATE tableau_rows SET rm_value = 'Dana' WHERE key_text = 'DL-1002'").run();
    const dana = await app.signIn('dana');
    let page = await (await app.get(dana, '/admin/tableau')).text();
    assert.match(page, /Map to Priya Nair\?/);
    assert.match(page, /Map to Tom Reyes\?/);
    assert.match(page, /No single user has this name/);
    assert.equal(scalar(demo.db, 'SELECT count(*) FROM tableau_rm_map'), 0);
    // Two active users with one name: no suggestion for it.
    demo.db.prepare('UPDATE users SET display_name = ? WHERE email = ?').run('Tom Reyes', PRIYA);
    page = await (await app.get(dana, '/admin/tableau')).text();
    assert.doesNotMatch(page, /Map to Tom Reyes\?/);
    demo.db.prepare("UPDATE users SET display_name = 'Priya Nair' WHERE email = ?").run(PRIYA);
    const response = await app.post(dana, '/admin/tableau/rm', {
      idempotencyKey: randomUUID(),
      value: 'tom reyes',
      userId: userId(demo.db, 'tom.reyes@cu-demo.test'),
    });
    assert.equal(response.status, 303, await response.clone().text());
    page = await (await app.get(dana, '/admin/tableau?mapped=1')).text();
    assert.match(page, /Saved\. The mapping is in the list below/);
    assert.equal(scalar(demo.db, 'SELECT count(*) FROM tableau_rm_map'), 1);
  });
});

test('the drift report lists loans whose balance or maturity differs, and leaves out a $0.50 gap', async () => {
  await withApp(async (demo, app) => {
    await syncDisagreement(demo);
    const rows = await csvRows(app, 'dana', '/reports/tableau-drift.csv?section=loans-differ');
    const mine = rows.filter((row) => row.Loan === 'DL-1002');
    assert.deepEqual(mine.map((row) => row.Figure).sort(), ['Balance', 'Maturity']);
    const balance = mine.find((row) => row.Figure === 'Balance');
    assert.equal(balance?.Tableau, '515000.00');
    assert.equal(balance?.Feed, 'Loan portfolio');
    assert.match(balance?.['Tableau date'] ?? '', /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(balance?.['CRM date'] !== undefined);
    const maturity = mine.find((row) => row.Figure === 'Maturity');
    assert.equal(maturity?.Tableau, addDays(configuredToday(), 300));
    assert.ok(!rows.some((row) => row.Loan === 'DL-1003' && row.Figure === 'Balance'));
    const page = await (await app.get(await app.signIn('dana'), '/reports/tableau-drift')).text();
    assert.match(page, /Loans that differ from Tableau/);
    assert.match(page, /href="\/reports\/tableau-drift\.csv\?section=loans-differ"/);
  });
});

test('a Special Assets loan never reaches a Business Banking manager, and does reach Special Assets', async () => {
  await withApp(async (demo, app) => {
    await sync(demo, demo.bookId);
    await sync(demo, demo.loanId, {
      [LOAN_VIEW]: [LOAN_HEADER, loanRow('SA-2001', '$987,654.00', '2031-01-01')].join('\n'),
    });
    const path = '/reports/tableau-drift.csv?section=loans-differ';
    const marcus = await csvRows(app, 'marcus', path);
    assert.ok(!marcus.some((row) => row.Loan === 'SA-2001'));
    const page = await (await app.get(await app.signIn('marcus'), '/reports/tableau-drift')).text();
    assert.doesNotMatch(page, /SA-2001/);
    const omar = await csvRows(app, 'omar', path);
    assert.ok(omar.some((row) => row.Loan === 'SA-2001' && row.Figure === 'Balance'));
  });
});

test('members in Tableau that the CRM holds as prospects are listed', async () => {
  await withApp(async (demo, app) => {
    await sync(demo, demo.bookId);
    const company = companyOfMember(demo.db, 'M-1003');
    demo.db.prepare("UPDATE companies SET lifecycle = 'prospect' WHERE id = ?").run(company);
    const closed = companyOfMember(demo.db, 'M-1005');
    demo.db
      .prepare("UPDATE memberships SET closed_on = '2026-01-01' WHERE company_id = ?")
      .run(closed);
    const rows = await csvRows(app, 'dana', '/reports/tableau-drift.csv?section=members-differ');
    const byNumber = Object.fromEntries(rows.map((row) => [row['Member number'], row]));
    assert.equal(byNumber['M-1003']?.['In the CRM'], 'Prospect in the CRM');
    assert.equal(byNumber['M-1005']?.['In the CRM'], 'No open membership in the CRM');
    assert.equal(byNumber['M-1003']?.Feed, 'Commercial book of business');
    assert.equal(byNumber['M-1004'], undefined);
  });
});

test('the loan page and the company Loans card mark a loan that differs from Tableau, with the value and date', async () => {
  await withApp(async (demo, app) => {
    await syncDisagreement(demo);
    const company = String(
      scalar(demo.db, 'SELECT borrower_company_id FROM loans WHERE loan_number = ?', 'DL-1002'),
    );
    const marcus = await app.signIn('marcus');
    const loan = await (await app.get(marcus, `/loans/${loanId(demo, 'DL-1002')}`)).text();
    const card = await (await app.get(marcus, `/companies/${company}`)).text();
    for (const page of [loan, card]) {
      assert.match(page, /Differs from Tableau/);
      assert.match(page, /Loan portfolio shows balance \$515,000\.00 and matures /);
      assert.match(page, /as of [A-Z][a-z]{2} \d{1,2}, \d{4}/);
    }
    const agreeing = await (await app.get(marcus, `/loans/${loanId(demo, 'DL-1003')}`)).text();
    assert.doesNotMatch(agreeing, /Differs from Tableau/);
  });
});

test('the prep sheet names the source of a maturity and shows the same marker in the Tableau box', async () => {
  await withApp(async (demo, app) => {
    await syncDisagreement(demo);
    const company = String(
      scalar(demo.db, 'SELECT borrower_company_id FROM loans WHERE loan_number = ?', 'DL-1002'),
    );
    const page = await (
      await app.get(await app.signIn('priya'), `/companies/${company}/prep`)
    ).text();
    assert.match(page, /Loan DL-1002 matures [A-Z][a-z]{2} \d{1,2}, \d{4}, in 40 days/);
    assert.match(
      page,
      /CRM loan record; Loan portfolio shows [A-Z][a-z]{2} \d{1,2}, \d{4}, as of /,
    );
    assert.match(page, /Differs from Tableau/);
  });
});

test('the company page says Managed by Tableau instead of Set owner, and links the drift report for managers only', async () => {
  await withApp(async (demo, app) => {
    await syncAll(demo);
    const company = companyOfMember(demo.db, 'M-1002');
    const dana = await (await app.get(await app.signIn('dana'), `/companies/${company}`)).text();
    assert.match(dana, /Managed by Tableau \(Commercial book of business\)/);
    assert.doesNotMatch(dana, />Set owner</);
    assert.match(dana, /href="\/reports\/tableau-drift"/);
    const priya = await (await app.get(await app.signIn('priya'), `/companies/${company}`)).text();
    assert.match(priya, /Managed by Tableau/);
    assert.doesNotMatch(priya, /href="\/reports\/tableau-drift"/);
  });
});

test('the company panel names the feed once and each fact plainly', async () => {
  await withApp(async (demo, app) => {
    await syncAll(demo);
    const company = companyOfMember(demo.db, 'M-1002');
    const page = await (await app.get(await app.signIn('dana'), `/companies/${company}`)).text();
    assert.match(page, /<h3>Commercial book of business<\/h3>/);
    assert.match(page, /<dt>Total deposits<\/dt>/);
    assert.doesNotMatch(page, /Commercial book of business: Total deposits/);
  });
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { configuredToday } from '../src/dates.ts';
import { demoEnrichmentRuntime } from '../src/demo/enrichment.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { refreshIndustry } from '../src/enrichment/industry.ts';
import { currentEnrichment, useEnrichment } from '../src/enrichment/config.ts';
import { actorOf, companyId } from './enrichment-harness.ts';
import { LOAN_HEADER, LOAN_VIEW, scalar, setup, sync } from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const MERIDIAN = 'Meridian Point Logistics';
const HEADINGS = [
  'Meeting prep',
  'Talking points',
  'Business profile',
  'Book of business (Tableau)',
  'Open deals',
  'Recent activity and open tasks',
  'People',
  'Industry',
];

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

/** Marcus looks the company up at Apollo and refreshes its industry; Dana syncs the Tableau book. */
async function enrich(demo: Demo, app: App, company: string) {
  const marcus = await app.signIn('marcus');
  await app.post(marcus, `/companies/${company}/enrich`, { provider: 'apollo' });
  await app.post(marcus, `/companies/${company}/refresh-industry`, { to: 'prep' });
  await sync(demo, demo.bookId);
}

async function sheet(app: App, who: string, company: string, query = ''): Promise<string> {
  const response = await app.get(await app.signIn(who), `/companies/${company}/prep${query}`);
  assert.equal(response.status, 200);
  return response.text();
}

function logMeeting(demo: Demo, by: string, company: string, subject: string): string {
  const contact = scalar(
    demo.db,
    'SELECT contact_id FROM company_contacts WHERE company_id = ? ORDER BY rowid LIMIT 1',
    company,
  );
  const result = runCommand(demo.db, actorOf(demo, by), {
    command: 'activity.log',
    idempotencyKey: randomUUID(),
    input: {
      kind: 'meeting',
      occurredAt: `${addDays(configuredToday(), 2)}T15:00`,
      subject,
      companyId: company,
      contactId: contact,
    },
  }) as { id: string };
  return result.id;
}

test('the sheet has its sections in order, and a flag for the mismatch company says why it fired', async () => {
  await withApp(async (demo, app) => {
    const company = companyId(demo, MERIDIAN);
    await enrich(demo, app, company);
    const page = await sheet(app, 'priya', company);
    const places = HEADINGS.map((heading) => page.indexOf(`>${heading}</h2>`));
    assert.ok(
      places.every((place) => place > 0),
      `every section is there: ${places}`,
    );
    assert.deepEqual(
      places,
      [...places].sort((a, b) => a - b),
      'in the order of the brief',
    );
    assert.match(page, /Room to grow: ask what banking they do elsewhere/);
    assert.match(
      page,
      /Why: Estimated revenue \$52\.0M \(Apollo, [A-Z][a-z]{2} \d{1,2}, \d{4}\); deposits with us \$730K \(Tableau commercial book of business, as of [A-Z][a-z]{2} \d{1,2}, \d{4}\)\./,
    );
    assert.match(page, /Source: Apollo, .*; Tableau commercial book of business, as of /);
    assert.match(page, /Industry headwinds/);
    assert.match(page, /Outlook: declining/);
    assert.match(page, /Sample text, fictional:/);
    assert.match(page, />Book of business \(Tableau\)<\/h2>/);
    assert.match(page, /Relationship manager/);
  });
});

test('the flags come from fixed rules: no deposits column marked means no Room to grow', async () => {
  await withApp(async (demo, app) => {
    const company = companyId(demo, MERIDIAN);
    await enrich(demo, app, company);
    demo.db.prepare('UPDATE tableau_columns SET is_deposits = 0').run();
    assert.doesNotMatch(await sheet(app, 'priya', company), /Room to grow/);
  });
});

test('opened from a meeting it shows the meeting, marks who attends and flags an RM who is not on it', async () => {
  await withApp(async (demo, app) => {
    const company = companyId(demo, MERIDIAN);
    const meeting = logMeeting(demo, 'marcus', company, 'Fleet renewal talk');
    const page = await sheet(app, 'priya', company, `?meeting=${meeting}`);
    assert.match(page, /Fleet renewal talk/);
    assert.match(page, /From our side[\s\S]*Marcus Oyelaran/);
    assert.match(page, /At this meeting/);
    assert.match(page, /Loop in the RM: tell Priya Nair about this meeting/);
    assert.match(
      page,
      /Priya Nair is the official relationship manager but is not on this meeting \(Marcus Oyelaran\)/,
    );
    const own = logMeeting(demo, 'priya', company, 'Priya meeting');
    assert.doesNotMatch(await sheet(app, 'priya', company, `?meeting=${own}`), /Loop in the RM/);
    assert.doesNotMatch(
      await sheet(app, 'priya', company),
      /Loop in the RM/,
      'no meeting, no flag',
    );
  });
});

test('a meeting that is not a visible meeting at this company answers 404', async () => {
  await withApp(async (demo, app) => {
    const company = companyId(demo, MERIDIAN);
    const priya = await app.signIn('priya');
    const elsewhere = logMeeting(
      demo,
      'priya',
      companyId(demo, 'Brindle Creek Bakery'),
      'Elsewhere',
    );
    const note = scalar(demo.db, "SELECT id FROM activities WHERE kind = 'note' LIMIT 1") as string;
    for (const id of [elsewhere, note, randomUUID()]) {
      const response = await app.get(priya, `/companies/${company}/prep?meeting=${id}`);
      assert.equal(response.status, 404, id);
    }
    assert.equal((await app.get(priya, `/companies/${randomUUID()}/prep`)).status, 404);
  });
});

test('Priya sees no Special Assets work, task, note or walled loan fact on a shared company sheet', async () => {
  await withApp(async (demo, app) => {
    const company = String(
      scalar(demo.db, "SELECT borrower_company_id FROM loans WHERE loan_number = 'SA-2001'"),
    );
    const matures = addDays(configuredToday(), 40);
    await sync(demo, demo.bookId);
    await sync(demo, demo.loanId, {
      [LOAN_VIEW]: [LOAN_HEADER, `SA-2001,x,Tom Reyes,"$987,654.00",9,${matures}`].join('\n'),
    });
    const walledDeals = demo.db
      .prepare(
        `SELECT d.name FROM deals d JOIN units u ON u.id = d.unit_id
         WHERE d.company_id = ? AND u.name = 'Special Assets'`,
      )
      .all(company) as { name: string }[];
    const walledTasks = demo.db
      .prepare(
        `SELECT t.title FROM tasks t JOIN units u ON u.id = t.unit_id
         WHERE t.company_id = ? AND u.name = 'Special Assets'`,
      )
      .all(company) as { title: string }[];
    assert.ok(walledDeals.length > 0 && walledTasks.length > 0, 'the demo has walled work here');
    const priya = await sheet(app, 'priya', company);
    const renee = await sheet(app, 'renee', company);
    for (const { name } of walledDeals) {
      assert.ok(renee.includes(name), `Renee sees ${name}`);
      assert.ok(!priya.includes(name), `Priya must not see ${name}`);
    }
    for (const { title } of walledTasks) {
      assert.ok(renee.includes(title), `Renee sees ${title}`);
      assert.ok(!priya.includes(title), `Priya must not see ${title}`);
    }
    assert.ok(!priya.includes('Special Assets review'));
    assert.ok(!priya.includes('SA-2001'), 'neither the loan nor its Tableau row');
    assert.match(renee, /Renewal coming/);
    assert.match(renee, /Loan SA-2001 matures/);
    assert.doesNotMatch(priya, /Loan SA-2001/);
  });
});

test('vendor text is shown escaped, and only managers see Refresh industry', async () => {
  await withApp(async (demo, app) => {
    const company = companyId(demo, MERIDIAN);
    const runtime = demoEnrichmentRuntime();
    const client = runtime.providers.viq.client!;
    useEnrichment({
      providers: {
        ...runtime.providers,
        viq: {
          ...runtime.providers.viq,
          client: {
            ...client,
            industry: async (naics) => ({
              ...(await client.industry!(naics)),
              points: ['<script>alert(1)</script> volumes fell'],
            }),
          },
        },
      },
    });
    await refreshIndustry(demo.db, useRuntime(), actorOf(demo, 'marcus'), '484121');
    const priya = await sheet(app, 'priya', company);
    assert.match(priya, /&lt;script&gt;alert\(1\)&lt;\/script&gt; volumes fell/);
    assert.doesNotMatch(priya, /<script>alert/);
    assert.doesNotMatch(priya, /Refresh industry/);
    assert.match(await sheet(app, 'marcus', company), /Refresh industry/);
  });
});

function useRuntime() {
  const runtime = currentEnrichment();
  assert.ok(runtime);
  return runtime;
}

test('the sheet is linked from the company page and the deal page, and prints without chrome', async () => {
  await withApp(async (demo, app) => {
    const company = companyId(demo, MERIDIAN);
    const priya = await app.signIn('priya');
    const page = await (await app.get(priya, `/companies/${company}`)).text();
    assert.match(page, new RegExp(`href="/companies/${company}/prep"[^>]*>\\s*Meeting prep`));
    const deal = scalar(demo.db, 'SELECT id FROM deals WHERE company_id = ? LIMIT 1', company);
    const dealPage = await (await app.get(priya, `/deals/${String(deal)}`)).text();
    assert.match(dealPage, new RegExp(`href="/companies/${company}/prep"`));
    const css = await (await app.get(priya, '/static/styles.css')).text();
    assert.match(css, /@media print[\s\S]*\.prep \.card/);
  });
});

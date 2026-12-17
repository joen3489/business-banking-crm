import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { cleanViewQuery } from '../src/domain/saved-views.ts';
import { ADMIN, BANKER, run, statusOf } from './helpers.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { addMember, buildTeams } from './sight-harness.ts';
import { startClient } from './sight-client.ts';
import type { Client } from './sight-client.ts';

/** The text of every table heading on a page, in order. */
function headings(page: string): string[] {
  const table = page.slice(page.indexOf('<thead>'), page.indexOf('</thead>'));
  return [...table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((match) =>
    (match[1] ?? '')
      .replace(/<span[^>]*role="tooltip"[^>]*>[\s\S]*?<\/span>/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[▲▼?]/g, '')
      .replace(/What is .*$/, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function addField(db: DatabaseSync, label: string, flags: object = {}): string {
  return run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label,
    kind: 'text',
    showInList: true,
    ...flags,
  }).id;
}

function addDeal(db: DatabaseSync, owner: Actor, name: string, pipeline = 'commercial') {
  return run(db, owner, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db, pipeline),
    product: pipeline === 'sba' ? 'sba_7a' : 'term_loan',
    name,
  });
}

test('an unknown column key is left out of a view, never refused; a list without columns drops them', () => {
  assert.equal(cleanViewQuery('deals', 'cols=bogus,amount&status=open'), 'cols=amount&status=open');
  assert.equal(cleanViewQuery('deals', 'cols=bogus'), '');
  assert.equal(cleanViewQuery('deals', 'cols=amount&cols=product'), 'cols=amount%2Cproduct');
  assert.equal(cleanViewQuery('tasks', 'cols=amount&tab=team'), 'tab=team');
});

const USUAL_DEAL_HEADINGS = [
  'Deal',
  'Company',
  'Stage',
  'Amount',
  'Owner',
  'Expected close',
  'Weighted',
  'Next task',
  'SBA region',
];

const CHOSEN_DEAL_HEADINGS = [
  'Deal',
  'Stage',
  'Amount',
  'Owner',
  'Expected close',
  'Next task',
  'Product',
  'Referral source',
  'SBA region',
];

type Fixture = Pick<ReturnType<typeof buildTeams>, 'db' | 'units' | 'actors'> & {
  client: Client;
  viewId: string;
  cols: string[];
};

/** The manager marks the view North's default: a North banker lands on it, a South banker does not. */
async function landsOnDefault({ db, units, actors, client, viewId, cols }: Fixture) {
  const manager = actors.northManager;
  const view = { id: viewId, version: 1 };
  const marked = await client.post(manager, `/views/${view.id}/team-default`, {
    teamDefault: '1',
    expectedVersion: String(view.version),
  });
  assert.equal(marked.status, 303);
  assert.match(
    (await client.get(manager, marked.location ?? '')).text,
    /SBA review: Saved\. The team now opens this list on this view\./,
  );
  const teammate = addMember(db, 'north-second', 'banker', units.north);
  const lands = await client.get(teammate, '/deals');
  assert.equal(lands.status, 303);
  assert.equal(
    lands.location,
    `/deals?${new URLSearchParams({ cols: cols.join(',') })}&status=open`,
  );
  const standard = await client.get(teammate, '/deals?view=standard');
  assert.equal(standard.status, 200);
  assert.match(standard.text, /aria-current="true"\s*>Standard</);
  const other = await client.get(actors.southBanker, '/deals');
  assert.equal(other.status, 200);
  assert.doesNotMatch(other.text, /SBA review/);
}

test('acceptance: choose deal columns, save them as a view, its CSV matches, and a manager makes it the team default', async () => {
  const { db, units, actors } = buildTeams();
  const field = addField(db, 'SBA region');
  addDeal(db, actors.northBanker, 'Harbor Equipment');
  const manager = actors.northManager;
  const client = await startClient(db);
  try {
    const usual = await client.get(manager, '/deals?status=open');
    assert.deepEqual(headings(usual.text).slice(1), USUAL_DEAL_HEADINGS);
    assert.match(usual.text, /<summary>Columns<\/summary>/);
    const cols = [
      'stage',
      'amount',
      'owner',
      'close',
      'next',
      'product',
      'referral',
      `cf_${field}`,
    ];
    const query = `status=open&${cols.map((key) => `cols=${key}`).join('&')}`;
    const chosen = await client.get(manager, `/deals?${query}`);
    const shown = CHOSEN_DEAL_HEADINGS;
    assert.deepEqual(headings(chosen.text).slice(1), shown);
    const saved = await client.post(manager, '/views', {
      list: 'deals',
      name: 'SBA review',
      query,
      sharedUnitId: units.north,
    });
    assert.equal(saved.status, 303);
    const view = db.prepare('SELECT * FROM saved_views WHERE name = ?').get('SBA review') as {
      id: string;
      query: string;
      columns: string;
      version: number;
    };
    assert.equal(view.query, 'status=open');
    assert.equal(view.columns, cols.join(','));
    const tab = (await client.get(manager, saved.location ?? '')).text;
    assert.match(tab, /aria-current="true"\s*>SBA review</);
    assert.deepEqual(headings(tab).slice(1), shown);
    const csvHref = /href="(\/deals\.csv[^"]*)"/.exec(tab)?.[1]?.replaceAll('&amp;', '&') ?? '';
    const csv = await client.get(manager, csvHref);
    assert.equal(csv.text.split('\n')[0]?.trim(), shown.join(','));
    assert.match(csv.text, /Harbor Equipment/);
    await landsOnDefault({ db, units, actors, client, viewId: view.id, cols });
  } finally {
    client.close();
  }
});

test('a bad column key in the address is ignored and sorting works on a chosen column', async () => {
  const { db, actors } = buildTeams();
  const client = await startClient(db);
  try {
    const page = await client.get(
      actors.northManager,
      '/deals?cols=bogus,amount,product&sort=product&dir=desc',
    );
    assert.equal(page.status, 200);
    const heads = headings(page.text);
    assert.deepEqual(heads.slice(1), ['Deal', 'Amount', 'Product']);
    assert.match(
      page.text,
      /<th scope="col" aria-sort="descending"><a class="sort-link"[^>]*>Product/,
    );
    const none = await client.get(actors.northManager, '/deals?cols=bogus');
    assert.ok(headings(none.text).includes('Weighted'), 'unknown keys only: the usual columns');
    assert.match(page.text, /<summary>Filters<\/summary>/, 'chosen columns are not filters');
    const filtered = await client.get(actors.northManager, '/deals?cols=amount&status=won');
    assert.match(filtered.text, /<summary>Filters · 1 on<\/summary>/);
  } finally {
    client.close();
  }
});

test('only an admin or a manager of the team marks a team default; one default per list and team', async () => {
  const { db, units, actors } = buildTeams();
  const shared = (name: string, actor: Actor, unit: string | null) =>
    run(db, actor, 'savedView.create', { list: 'deals', name, query: '', sharedUnitId: unit });
  const first = shared('First', actors.northManager, units.north);
  const second = shared('Second', ADMIN, units.north);
  const mine = shared('Mine', actors.northManager, null);
  const mark = (actor: Actor, id: string, version = 1) =>
    statusOf(() => run(db, actor, 'savedView.setTeamDefault', { id, teamDefault: true }, version));
  assert.equal(mark(actors.northBanker, first.id), 403);
  assert.equal(mark(actors.eastManager, first.id), 403);
  assert.equal(mark(actors.northManager, mine.id), 400);
  run(db, actors.northManager, 'savedView.setTeamDefault', { id: first.id, teamDefault: true }, 1);
  run(db, actors.northManager, 'savedView.setTeamDefault', { id: second.id, teamDefault: true }, 1);
  const defaults = db.prepare('SELECT name FROM saved_views WHERE team_default = 1').all() as {
    name: string;
  }[];
  assert.deepEqual(
    defaults.map((row) => row.name),
    ['Second'],
  );
  const audit = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'savedView.setTeamDefault'")
    .get() as { n: number };
  assert.equal(audit.n, 3, 'the cleared default has its own audit row');
  run(db, ADMIN, 'savedView.share', { id: second.id, sharedUnitId: units.south }, 2);
  const moved = db.prepare('SELECT team_default FROM saved_views WHERE id = ?').get(second.id) as {
    team_default: number;
  };
  assert.equal(moved.team_default, 0, 'sharing with another team stops it being a default');
  const columns = run(
    db,
    actors.northManager,
    'savedView.setColumns',
    {
      id: mine.id,
      columns: 'amount,bogus,product',
    },
    1,
  );
  assert.ok(columns.version);
  const row = db.prepare('SELECT columns FROM saved_views WHERE id = ?').get(mine.id) as {
    columns: string;
  };
  assert.equal(row.columns, 'amount,product');
  assert.equal(
    statusOf(() => run(db, BANKER, 'savedView.setColumns', { id: mine.id, columns: 'amount' }, 2)),
    404,
  );
});

test('a custom column limited to the SBA pipeline is hidden while the list shows another pipeline', async () => {
  const { db, actors } = buildTeams();
  addField(db, 'Guaranty percent', { pipelines: [pipelineId(db, 'sba')] });
  addField(db, 'Everywhere');
  addDeal(db, actors.northBanker, 'Harbor SBA', 'sba');
  const client = await startClient(db);
  try {
    const commercial = (
      await client.get(actors.northManager, `/deals?pipelineId=${pipelineId(db)}`)
    ).text;
    assert.doesNotMatch(commercial, /Guaranty percent/);
    assert.ok(headings(commercial).includes('Everywhere'));
    const sba = (
      await client.get(actors.northManager, `/deals?pipelineId=${pipelineId(db, 'sba')}`)
    ).text;
    assert.ok(headings(sba).includes('Guaranty percent'));
    assert.match(sba, /value="cf_[0-9a-f-]+"[^>]*\s*\/>\s*Guaranty percent/);
  } finally {
    client.close();
  }
});

test('sight: a walled team’s deal and call never count in Open deals or Last contact on the companies list', async () => {
  const { db, actors, companyId } = buildTeams();
  run(db, actors.eastBanker, 'activity.log', {
    kind: 'call',
    subject: 'East call',
    companyId,
    occurredAt: '2026-12-01T15:00',
  });
  const client = await startClient(db);
  try {
    const row = (page: string) => {
      const start = page.indexOf('>Shared Co</a');
      return page.slice(start, page.indexOf('</tr>', start));
    };
    const north = row((await client.get(actors.northBanker, '/companies?view=standard')).text);
    assert.match(north, /data-label="Open deals">2</, 'North and South deals, not East');
    assert.match(north, /data-label="Last contact">Never</);
    const east = row((await client.get(actors.eastBanker, '/companies?view=standard')).text);
    assert.match(east, /data-label="Open deals">1</);
    assert.doesNotMatch(east, /data-label="Last contact">Never</);
    const csv = (await client.get(actors.northBanker, '/companies.csv?cols=openDeals,lastContact'))
      .text;
    assert.match(csv, /^Company,Open deals,Last contact/);
    assert.match(csv, /Shared Co,2,\s*$/m);
  } finally {
    client.close();
  }
});

test('lists link every name: a contact’s company, a source’s contact, and an unlinked borrower to its fix', async () => {
  const { db, actors, companyId } = buildTeams();
  const contact = run(db, actors.northBanker, 'contact.create', {
    firstName: 'Ruth',
    lastName: 'Okafor',
  });
  run(db, actors.northBanker, 'companyContact.add', {
    companyId,
    contactId: contact.id,
    role: 'cfo',
  });
  run(db, actors.northBanker, 'referralSource.create', {
    kind: 'cpa',
    name: 'Okafor CPA',
    contactId: contact.id,
  });
  const loan = run(db, actors.northBanker, 'loan.create', {
    product: 'term_loan',
    originalAmountCents: 100_000_00,
    status: 'booked',
  });
  const client = await startClient(db);
  try {
    const contacts = (await client.get(actors.northBanker, '/contacts')).text;
    assert.match(contacts, new RegExp(`<a href="/companies/${companyId}">Shared Co</a>`));
    const sources = (await client.get(actors.northBanker, '/referral-sources')).text;
    assert.match(sources, new RegExp(`<a href="/contacts/${contact.id}">Ruth Okafor</a>`));
    const loans = (await client.get(actors.northBanker, '/loans?view=standard')).text;
    assert.match(
      loans,
      new RegExp(
        `href="/loans/${loan.id}\\?add=link-borrower#link-borrower"><span[^>]*>Borrower not linked`,
      ),
    );
    const reader = (await client.get(actors.northAnalyst, '/loans?view=standard')).text;
    assert.doesNotMatch(reader, /add=link-borrower/);
    const fix = (await client.get(actors.northBanker, `/loans/${loan.id}?add=link-borrower`)).text;
    assert.match(fix, /<details class="add" id="link-borrower"\s+open/);
  } finally {
    client.close();
  }
});

test('bulk actions fold, and the select-all link ticks every row on the page', async () => {
  const { db, actors } = buildTeams();
  run(db, actors.northManager, 'prospectList.create', { name: 'Spring' });
  const client = await startClient(db);
  try {
    const page = (await client.get(actors.northManager, '/companies')).text;
    assert.match(
      page,
      /<details class="bulk-fold">\s*<summary>Bulk actions on ticked rows<\/summary>/,
    );
    assert.match(page, /aria-label="Select every row on this page"\s*>All</);
    assert.doesNotMatch(page, /name="companyId" value="[^"]+" aria-label="[^"]+" checked/);
    const all = (await client.get(actors.northManager, '/companies?pick=all')).text;
    assert.match(all, /name="companyId" value="[^"]+" aria-label="Select Shared Co" checked/);
    assert.match(all, /aria-label="Clear the ticks on this page"\s*>None</);
    const deals = (await client.get(actors.northManager, '/deals?pick=all')).text;
    assert.match(deals, /name="dealId"[\s\S]*?checked/);
  } finally {
    client.close();
  }
});

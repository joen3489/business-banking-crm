import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, count, freshDatabase, run, statusOf } from './helpers.ts';
import { addCompany, addContact } from './deal-helpers.ts';
import { addDealFor, buildTeams, crawl } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

const linkOf = (db: ReturnType<typeof freshDatabase>) =>
  db.prepare('SELECT * FROM company_relations ORDER BY rowid').all() as {
    id: string;
    company_a_id: string;
    company_b_id: string;
    kind: string;
    note: string | null;
    version: number;
  }[];

function twoCompanies() {
  const db = freshDatabase();
  const first = run(db, BANKER, 'company.create', { legalName: 'Alder Holdings' }).id;
  const second = run(db, BANKER, 'company.create', { legalName: 'Birch Farms' }).id;
  return { db, first, second };
}

function roleAt(
  db: ReturnType<typeof freshDatabase>,
  company: string,
  contact: string,
  role = 'owner',
) {
  run(db, BANKER, 'companyContact.add', { companyId: company, contactId: contact, role });
}

test('a parent link keeps its direction and any other kind is stored once, whichever way it was added', () => {
  const { db, first, second } = twoCompanies();
  const parent = run(db, BANKER, 'companyRelation.add', {
    companyId: second,
    otherCompanyId: first,
    kind: 'parent_of',
  });
  let [row] = linkOf(db);
  assert.equal(row?.company_a_id, second, 'the parent is first');
  assert.equal(row?.company_b_id, first);
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'companyRelation.add', {
        companyId: first,
        otherCompanyId: second,
        kind: 'affiliate',
      }),
    ),
    409,
  );
  run(db, BANKER, 'companyRelation.remove', { id: parent.id }, parent.version);
  run(db, BANKER, 'companyRelation.add', {
    companyId: second,
    otherCompanyId: first,
    kind: 'affiliate',
    note: 'Shared yard',
  });
  [row] = linkOf(db);
  assert.equal(row?.company_a_id, [first, second].sort()[0], 'no direction: lower id first');
  assert.equal(row?.note, 'Shared yard');
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'companyRelation.add', {
        companyId: first,
        otherCompanyId: second,
        kind: 'other',
      }),
    ),
    409,
    'the reverse pair is refused',
  );
});

test('a link refuses itself, a missing company, an unknown kind and an analyst', () => {
  const { db, first, second } = twoCompanies();
  const add = (input: Record<string, unknown>, actor: Actor = BANKER) =>
    statusOf(() => run(db, actor, 'companyRelation.add', { kind: 'affiliate', ...input }));
  assert.equal(add({ companyId: first, otherCompanyId: first }), 400);
  assert.equal(add({ companyId: first, otherCompanyId: 'no-such-company' }), 404);
  assert.equal(add({ companyId: first, otherCompanyId: second, kind: 'rival' }), 400);
  assert.equal(add({ companyId: first, otherCompanyId: second }, ANALYST), 403);
  assert.equal(count(db, 'company_relations'), 0);
});

test('update is versioned and can flip the direction; remove deletes; both are audited', () => {
  const { db, first, second } = twoCompanies();
  const made = run(db, MANAGER, 'companyRelation.add', {
    companyId: first,
    otherCompanyId: second,
    kind: 'parent_of',
  });
  assert.equal(
    statusOf(() =>
      run(
        db,
        BANKER,
        'companyRelation.update',
        { id: made.id, kind: 'parent_of', parentId: second },
        9,
      ),
    ),
    409,
    'a stale version',
  );
  assert.equal(
    statusOf(() =>
      run(
        db,
        BANKER,
        'companyRelation.update',
        { id: made.id, kind: 'parent_of', parentId: 'x' },
        1,
      ),
    ),
    400,
    'the parent must be one of the two',
  );
  const changed = run(
    db,
    BANKER,
    'companyRelation.update',
    { id: made.id, kind: 'parent_of', parentId: second, note: 'Flipped' },
    1,
  );
  assert.equal(changed.version, 2);
  assert.equal(linkOf(db)[0]?.company_a_id, second);
  run(db, BANKER, 'companyRelation.remove', { id: made.id }, 2);
  assert.equal(count(db, 'company_relations'), 0);
  const audited = db
    .prepare("SELECT command FROM audit_log WHERE record_type = 'company_relation' ORDER BY rowid")
    .all() as { command: string }[];
  assert.deepEqual(
    audited.map((entry) => entry.command),
    ['companyRelation.add', 'companyRelation.update', 'companyRelation.remove'],
  );
});

test('merging a company moves its links, drops one that would join a company to itself, and undo restores them', () => {
  const { db, first, second } = twoCompanies();
  const third = run(db, BANKER, 'company.create', { legalName: 'Cedar Mills' }).id;
  const fourth = run(db, BANKER, 'company.create', { legalName: 'Dune Freight' }).id;
  const link = (a: string, b: string, kind = 'affiliate') =>
    run(db, BANKER, 'companyRelation.add', { companyId: a, otherCompanyId: b, kind });
  link(first, second);
  link(first, third);
  link(second, third);
  link(first, fourth, 'common_owner');
  const merged = run(db, MANAGER, 'company.merge', { survivorId: second, loserId: first }, 1);
  const rows = linkOf(db).filter((row) => row.company_a_id === row.company_b_id);
  assert.equal(rows.length, 0, 'no company is related to itself');
  const live = linkOf(db).filter((row) =>
    [first].every((loser) => row.company_a_id !== loser && row.company_b_id !== loser),
  );
  const pairs = live.map((row) => [row.company_a_id, row.company_b_id].sort().join('/')).sort();
  assert.deepEqual(
    pairs,
    [[second, third].sort().join('/'), [second, fourth].sort().join('/')].sort(),
    'the duplicate with the third company stays once; the fourth moves over',
  );
  assert.equal(
    count(db, 'company_relations') - live.length,
    1,
    'the duplicate stays behind on the merged company',
  );
  run(db, ADMIN, 'company.undoMerge', { id: (merged as unknown as { mergeId: string }).mergeId });
  const back = linkOf(db)
    .map((row) => [row.company_a_id, row.company_b_id].sort().join('/'))
    .sort();
  const expected = [
    [first, second],
    [first, third],
    [second, third],
    [first, fourth],
  ]
    .map((pair) => pair.sort().join('/'))
    .sort();
  assert.deepEqual(back, expected);
});

test('the company page lists linked companies and a company found by a shared owner, with household totals', async () => {
  const { db, first, second } = twoCompanies();
  const third = run(db, BANKER, 'company.create', { legalName: 'Cedar Mills' }).id;
  const jane = addContact(db, 'Jane Doe');
  roleAt(db, first, jane);
  roleAt(db, third, jane);
  run(db, BANKER, 'companyRelation.add', {
    companyId: first,
    otherCompanyId: second,
    kind: 'parent_of',
    note: 'Land company',
  });
  const pages = await crawl(db, BANKER, [
    `/companies/${first}`,
    `/companies/${third}`,
    `/companies/${second}`,
  ]);
  const own = pages[`/companies/${first}`]?.text ?? '';
  assert.match(own, /Related companies/);
  assert.match(own, /Birch Farms/);
  assert.match(own, /Subsidiary/);
  assert.match(own, /Land company/);
  assert.match(own, /Same owner: Jane Doe/);
  assert.match(own, /Cedar Mills/);
  assert.match(own, /Household total/);
  assert.match(pages[`/companies/${second}`]?.text ?? '', /Parent company/);
  assert.match(pages[`/companies/${third}`]?.text ?? '', /Same owner: Jane Doe/);
  assert.match(pages[`/companies/${third}`]?.text ?? '', /Alder Holdings/);
});

test('a stored link replaces the found one, and an ended owner role is not a tie', async () => {
  const { db, first, second } = twoCompanies();
  const jane = addContact(db, 'Jane Doe');
  roleAt(db, first, jane);
  roleAt(db, second, jane);
  run(db, BANKER, 'companyRelation.add', {
    companyId: first,
    otherCompanyId: second,
    kind: 'affiliate',
  });
  const stored =
    (await crawl(db, BANKER, [`/companies/${first}`]))[`/companies/${first}`]?.text ?? '';
  assert.doesNotMatch(stored, /Same owner/);
  run(db, BANKER, 'companyRelation.remove', { id: linkOf(db)[0]?.id ?? '' }, 1);
  const link = db
    .prepare('SELECT id, version FROM company_contacts WHERE company_id = ? AND contact_id = ?')
    .get(second, jane) as { id: string; version: number };
  run(db, BANKER, 'companyContact.end', { id: link.id }, link.version);
  const ended =
    (await crawl(db, BANKER, [`/companies/${first}`]))[`/companies/${first}`]?.text ?? '';
  assert.doesNotMatch(ended, /Same owner/);
});

test('the forms add, change and remove a link and each ends with a notice', async () => {
  const { db, first, second } = twoCompanies();
  const client = await startClient(db);
  try {
    const added = await client.post(BANKER, `/companies/${first}/related`, {
      otherCompanyId: second,
      relation: 'parent',
      note: 'Holding company',
    });
    assert.equal(added.status, 303);
    assert.match(added.location ?? '', /saved=related/);
    assert.equal(linkOf(db)[0]?.company_a_id, second, 'Birch is the parent of Alder');
    const [row] = linkOf(db);
    const changed = await client.post(BANKER, `/companies/${first}/related/${row?.id}/update`, {
      relation: 'subsidiary',
      note: 'Now ours',
      expectedVersion: '1',
    });
    assert.equal(changed.status, 303);
    assert.equal(linkOf(db)[0]?.company_a_id, first);
    const notice = await client.get(BANKER, changed.location ?? '/');
    assert.match(notice.text, /role="status">Saved\./);
    const elsewhere = await client.post(BANKER, `/companies/${second}/related/${row?.id}/remove`, {
      expectedVersion: '2',
    });
    assert.equal(elsewhere.status, 303, 'either end may remove it');
    const gone = await client.get(BANKER, `/companies/${second}?saved=unrelated`);
    assert.match(gone.text, /Link removed\./);
    assert.equal(count(db, 'company_relations'), 0);
    const stray = await client.post(BANKER, `/companies/${first}/related/nothing/remove`, {});
    assert.equal(stray.status, 404);
    const analyst = await client.post(ANALYST, `/companies/${first}/related`, {
      otherCompanyId: second,
      relation: 'other',
    });
    assert.equal(analyst.status, 403);
  } finally {
    client.close();
  }
});

const textsOf = (pages: Record<string, { text: string }>): string[] =>
  Object.values(pages).map((page) => page.text);

function bookLoan(
  db: ReturnType<typeof freshDatabase>,
  owner: Actor,
  company: string,
  cents: number,
  number: string,
) {
  const deal = addDealFor(db, company, owner, `Deal ${number}`);
  run(db, owner, 'loan.create', {
    borrowerCompanyId: company,
    dealId: deal,
    product: 'term_loan',
    originalAmountCents: cents,
    loanNumber: number,
    status: 'booked',
  });
}

test('a walled loan adds nothing to a related company, the household total or the prep sheet of another team', async () => {
  const { db, actors, companyId } = buildTeams();
  const sister = addCompany(db, 'Sister Orchards');
  run(db, actors.northBanker, 'companyRelation.add', {
    companyId,
    otherCompanyId: sister,
    kind: 'affiliate',
  });
  bookLoan(db, actors.northBanker, sister, 12_345_600, 'NORTH-REL');
  bookLoan(db, actors.eastBanker, sister, 98_765_400, 'EAST-REL');
  const house = `/companies/${companyId}`;
  const paths = [house, `${house}/prep`, `/companies/${sister}`];
  const north = textsOf(await crawl(db, actors.northBanker, paths));
  const east = textsOf(await crawl(db, actors.eastBanker, paths));
  for (const text of north) {
    assert.doesNotMatch(text, /987,654|1,111,110/);
  }
  for (const text of east) {
    assert.doesNotMatch(text, /123,456\.00/);
  }
  const [page, prep] = north;
  assert.match(page, /Sister Orchards/);
  assert.match(page, /\$123,456\.00/);
  assert.match(page, /Household total \$123,456\.00/);
  assert.match(east[0], /Household total \$987,654\.00/);
  assert.match(prep, /Related companies[\s\S]*Sister Orchards[\s\S]*Household total \$123,456\.00/);
});

test('the contact page lists the other businesses a person has a role at, with their totals', async () => {
  const { db, actors, companyId } = buildTeams();
  const farm = addCompany(db, 'Zed Farm Two');
  const mill = addCompany(db, 'Zed Mill Three');
  const jane = addContact(db, 'Jane Doe');
  roleAt(db, companyId, jane);
  roleAt(db, farm, jane, 'cfo');
  roleAt(db, mill, jane);
  bookLoan(db, actors.northBanker, farm, 5_000_000, 'N-FARM');
  bookLoan(db, actors.eastBanker, mill, 7_700_000, 'E-MILL');
  const page =
    (await crawl(db, actors.northBanker, [`/contacts/${jane}`]))[`/contacts/${jane}`]?.text ?? '';
  assert.match(page, /Other businesses/);
  assert.match(page, /Zed Farm Two/);
  assert.match(page, /\$50,000\.00/);
  assert.match(page, /Zed Mill Three/);
  assert.doesNotMatch(page, /77,000\.00/);
  const alone = addContact(db, 'Solo Person');
  roleAt(db, farm, alone);
  const solo =
    (await crawl(db, actors.northBanker, [`/contacts/${alone}`]))[`/contacts/${alone}`]?.text ?? '';
  assert.doesNotMatch(solo, /Other businesses/);
});

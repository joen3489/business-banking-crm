import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchSuggestions } from '../src/http/recents.ts';
import { dealPath } from '../src/http/paths.ts';
import { addContact } from './deal-helpers.ts';
import { run } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { addDealFor, buildTeams } from './sight-harness.ts';

function world() {
  const fixture = buildTeams();
  const { db, actors } = fixture;
  const banker = actors.northBanker;
  const company = run(db, banker, 'company.create', { legalName: 'Marsh Machining Inc' }).id;
  const contact = run(db, banker, 'contact.create', {
    firstName: 'Gideon',
    lastName: 'Marsh',
    companyId: company,
    role: 'owner',
  }).id;
  const task = run(db, banker, 'task.create', { title: 'Collect term sheet signatures' }).id;
  const event = run(db, banker, 'event.create', {
    name: 'Chamber breakfast',
    heldOn: '2026-12-20',
    location: 'Main hall',
  }).id;
  return { ...fixture, banker, company, contact, task, event };
}

test('a query with one visible result opens it; with two it lists both', async () => {
  const { db, banker, company, task, event } = world();
  const client = await startClient(db);
  try {
    const one = await client.get(banker, '/search?q=Collect+term+sheet');
    assert.equal(one.status, 303);
    assert.equal(one.location, `/tasks/${task}`);
    const chamber = await client.get(banker, '/search?q=Chamber+breakfast');
    assert.equal(chamber.location, `/events/${event}`);
    const company_ = await client.get(banker, '/search?q=Machining');
    assert.equal(company_.location, `/companies/${company}`);
    const two = await client.get(banker, '/search?q=Marsh');
    assert.equal(two.status, 200);
  } finally {
    client.close();
  }
});

test('two words from different records find the person and the company', async () => {
  const { db, banker, company, contact } = world();
  const client = await startClient(db);
  try {
    const reply = await client.get(banker, '/search?q=marsh+machining');
    assert.equal(reply.status, 200);
    assert.match(reply.text, new RegExp(`href="/companies/${company}"`));
    assert.match(reply.text, new RegExp(`href="/contacts/${contact}"`));
    assert.match(reply.text, /Gideon Marsh/);
  } finally {
    client.close();
  }
});

test('results include tasks by title and events, and the page has no second search box', async () => {
  const { db, banker, task, event } = world();
  const client = await startClient(db);
  try {
    const tasks = await client.get(banker, '/search?q=term+sheet+signatures&type=tasks');
    assert.match(tasks.text, new RegExp(`href="/tasks/${task}"`));
    assert.match(tasks.text, /Tasks \(1\)/);
    const events = await client.get(banker, '/search?q=hall&type=networking-events');
    assert.match(events.text, new RegExp(`href="/events/${event}"`));
    const page = await client.get(banker, '/search?q=Marsh');
    assert.equal((page.text.match(/type="search"/g) ?? []).length, 1);
    assert.doesNotMatch(page.text, /class="filters"/);
    const empty = await client.get(banker, '/search');
    assert.equal((empty.text.match(/type="search"/g) ?? []).length, 1);
  } finally {
    client.close();
  }
});

test('the search box offers recents and the viewer own companies, contacts and open deals', async () => {
  const { db, banker, actors, companyId } = world();
  const own = addDealFor(db, companyId, banker, 'Marsh equipment line');
  const others = addDealFor(db, companyId, actors.southBanker, 'South only deal');
  run(
    db,
    banker,
    'contact.setOwner',
    {
      id: addContact(db, 'Owned Person'),
      ownerId: banker.id,
    },
    1,
  );
  const names = searchSuggestions(db, banker);
  for (const name of ['Marsh Machining Inc', 'Marsh equipment line', 'Owned Person']) {
    assert.ok(names.includes(name), name);
  }
  assert.ok(!names.includes('South only deal'));
  assert.ok(own && others);
  const client = await startClient(db);
  try {
    const page = await client.get(banker, '/');
    assert.match(page.text, /<datalist id="search-recents">[\s\S]*Marsh equipment line/);
  } finally {
    client.close();
  }
});

test('a Special Assets deal is never suggested or opened for a Commercial banker', async () => {
  const { db, actors, units, companyId } = buildTeams();
  const banker = actors.northBanker;
  const secret = addDealFor(db, companyId, banker, 'Quarry workout plan');
  const east = addDealFor(db, companyId, actors.eastBanker, 'Harbor restructuring');
  db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.east, secret);
  const client = await startClient(db);
  try {
    for (const [name, id] of [
      ['Quarry workout plan', secret],
      ['Harbor restructuring', east],
    ] as const) {
      assert.ok(!searchSuggestions(db, banker).includes(name), name);
      const reply = await client.get(banker, `/search?q=${encodeURIComponent(name)}`);
      assert.equal(reply.status, 200, name);
      assert.match(reply.text, /No results/);
      assert.doesNotMatch(reply.text, new RegExp(id));
    }
    const today = (await client.get(banker, '/')).text;
    assert.doesNotMatch(today, /Quarry workout plan|Harbor restructuring/);
    const own = await client.get(actors.eastBanker, '/search?q=Harbor+restructuring');
    assert.equal(own.location, dealPath(east));
  } finally {
    client.close();
  }
});

test('a task or note in a hidden team is not found and never opened', async () => {
  const { db, actors, deals } = buildTeams();
  run(db, actors.eastBanker, 'task.create', { title: 'Escrow release letter', dealId: deals.east });
  const client = await startClient(db);
  try {
    const hidden = await client.get(actors.northBanker, '/search?q=Escrow+release');
    assert.equal(hidden.status, 200);
    assert.match(hidden.text, /No results/);
    assert.equal((await client.get(actors.eastBanker, '/search?q=Escrow+release')).status, 303);
  } finally {
    client.close();
  }
});

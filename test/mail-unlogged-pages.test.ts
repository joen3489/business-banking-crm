import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, ANALYST, BANKER, MANAGER, OTHER_BANKER, count } from './helpers.ts';
import { FakeGraph, connectMailbox, deltaPage } from './fake-graph.ts';
import {
  addCompany,
  get,
  kept,
  post,
  sessionFor,
  start,
  stranger,
  sync,
  turnOn,
} from './mail-unlogged-harness.ts';

test('the list page is the banker own: other bankers, managers and analysts are refused, an admin can read it', async () => {
  const env = await start();
  try {
    turnOn(env);
    await sync(env, [stranger()]);
    const other = connectMailbox(env.db, OTHER_BANKER, new FakeGraph());
    const mine = sessionFor(env, BANKER);
    const page = await (await get(env, mine, '/me/outlook/not-logged')).text();
    assert.match(page, /Lee Parker/);
    assert.match(page, /lee@cpa-firm\.example/);
    assert.match(page, /Referral for a new client/);
    assert.match(page, /Add as contact/);
    const byId = `/me/outlook/not-logged?connection=${env.id}`;
    for (const actor of [OTHER_BANKER, MANAGER, ANALYST]) {
      const session = sessionFor(env, actor);
      assert.equal((await get(env, session, byId)).status, 404, actor.id);
      const text = await (await get(env, session, '/me/outlook/not-logged')).text();
      assert.ok(!text.includes('Referral for a new client'), actor.id);
      assert.ok(!text.includes('cpa-firm'), actor.id);
    }
    const otherOwn = sessionFor(env, OTHER_BANKER);
    assert.equal(
      (await get(env, otherOwn, `/me/outlook/not-logged?connection=${other.connectionId}`)).status,
      200,
    );
    const admin = sessionFor(env, ADMIN);
    const seen = await get(env, admin, byId);
    assert.equal(seen.status, 200);
    const adminText = await seen.text();
    assert.match(adminText, /Referral for a new client/);
    assert.ok(!adminText.includes('Add as contact'));
    assert.ok(!adminText.includes('Dismiss'));
    assert.equal((await get(env, admin, '/me/outlook/not-logged')).status, 404);
  } finally {
    env.server.close();
  }
});

test('another banker or an admin cannot dismiss, or open the actions of, a banker row', async () => {
  const env = await start();
  try {
    turnOn(env);
    await sync(env, [stranger()]);
    const row = kept(env.db)[0] as { id: string };
    for (const actor of [OTHER_BANKER, ADMIN, MANAGER]) {
      const session = sessionFor(env, actor);
      assert.equal(
        (await post(env, session, `/me/outlook/not-logged/${row.id}/dismiss`)).status,
        404,
      );
      for (const action of ['contact', 'relationship']) {
        const response = await get(env, session, `/me/outlook/not-logged/${row.id}/${action}`);
        assert.equal(response.status, 404, `${actor.id} ${action}`);
      }
    }
    assert.equal(kept(env.db)[0]?.subject, 'Referral for a new client');
    const outsider = sessionFor(env, ANALYST);
    assert.equal((await post(env, outsider, '/me/outlook/not-logged/setting')).status, 403);
  } finally {
    env.server.close();
  }
});

test('the Outlook page offers the setting, off by default, and saves it with a notice', async () => {
  const env = await start();
  try {
    const session = sessionFor(env, BANKER);
    const off = await (await get(env, session, '/me/outlook')).text();
    assert.match(off, /Keep a private list of mail from people who are not contacts/);
    assert.ok(!off.includes('Open your Not logged list'));
    env.graph.on('mailFolders/inbox', () => deltaPage([], { delta: 'https://graph.test/fresh' }));
    const saved = await post(env, session, '/me/outlook/not-logged/setting', { enabled: 'on' });
    assert.equal(saved.status, 303);
    assert.equal(saved.headers.get('location'), '/me/outlook?notice=setting');
    const on = await (await get(env, session, '/me/outlook?notice=setting')).text();
    assert.match(on, /Saved\./);
    assert.match(on, /Open your Not logged list/);
    await post(env, session, '/me/outlook/not-logged/setting', {});
    const again = await (await get(env, session, '/me/outlook')).text();
    assert.ok(!again.includes('Open your Not logged list'));
    assert.equal(
      sessionFor(env, ADMIN) && (await get(env, sessionFor(env, ADMIN), '/admin/outlook')).status,
      200,
    );
  } finally {
    env.server.close();
  }
});

test('Dismiss removes the row and says so', async () => {
  const env = await start();
  try {
    turnOn(env);
    await sync(env, [stranger()]);
    const row = kept(env.db)[0] as { id: string };
    const session = sessionFor(env, BANKER);
    const response = await post(env, session, `/me/outlook/not-logged/${row.id}/dismiss`);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/me/outlook/not-logged?notice=removed');
    const page = await (await get(env, session, '/me/outlook/not-logged?notice=removed')).text();
    assert.match(page, /Removed from the list/);
    assert.ok(!page.includes('Referral for a new client'));
  } finally {
    env.server.close();
  }
});

test('Add as contact opens New contact filled in, guesses the one matching company, and removes the row once saved', async () => {
  const env = await start();
  try {
    turnOn(env);
    const company = addCompany(env.db, 'Parker CPA', 'https://www.cpa-firm.example/about');
    addCompany(env.db, 'Other firm', 'https://elsewhere.example');
    const session = sessionFor(env, BANKER);
    await sync(env, [stranger()]);
    const row = kept(env.db)[0] as { id: string };
    const form = await (await get(env, session, `/me/outlook/not-logged/${row.id}/contact`)).text();
    assert.match(form, /value="Lee"/);
    assert.match(form, /value="Parker"/);
    assert.match(form, /value="lee@cpa-firm\.example"/);
    assert.match(form, /name="companyId"\s+list="[^"]*"\s+value="Parker CPA"/);
    assert.match(form, /name="unloggedId"/);
    const saved = await post(env, session, '/contacts', {
      firstName: 'Lee',
      lastName: 'Parker',
      email: 'lee@cpa-firm.example',
      companyId: company,
      role: 'employee',
      unloggedId: row.id,
    });
    assert.equal(saved.status, 303);
    assert.equal(kept(env.db)[0]?.subject, '');
    const list = await (await get(env, session, '/me/outlook/not-logged')).text();
    assert.ok(!list.includes('Referral for a new client'));
    // The next sync logs the person's new mail normally; the old message is not fetched again.
    await sync(env, [stranger({ subject: 'Next message' })]);
    assert.equal(count(env.db, 'mail_messages'), 1);
    assert.equal(count(env.db, 'activities'), 1);
    assert.equal(count(env.db, 'mail_unlogged'), 1);
  } finally {
    env.server.close();
  }
});

test('the company is not guessed when two companies share the sender domain', async () => {
  const env = await start();
  try {
    turnOn(env);
    addCompany(env.db, 'Parker CPA', 'cpa-firm.example');
    addCompany(env.db, 'Parker CPA West', 'https://cpa-firm.example/west');
    await sync(env, [stranger()]);
    const row = kept(env.db)[0] as { id: string };
    const session = sessionFor(env, BANKER);
    const form = await (await get(env, session, `/me/outlook/not-logged/${row.id}/contact`)).text();
    assert.match(form, /name="companyId"\s+list="[^"]*"\s+value=""/);
  } finally {
    env.server.close();
  }
});

test('a failed save leaves the row on the list', async () => {
  const env = await start();
  try {
    turnOn(env);
    await sync(env, [stranger()]);
    const row = kept(env.db)[0] as { id: string };
    const session = sessionFor(env, BANKER);
    const response = await post(env, session, '/contacts', { unloggedId: row.id });
    assert.notEqual(response.status, 303);
    assert.equal(kept(env.db)[0]?.subject, 'Referral for a new client');
  } finally {
    env.server.close();
  }
});

test('Start a relationship opens the form with the second person and deal name filled, and removes the row once saved', async () => {
  const env = await start();
  try {
    turnOn(env);
    await sync(env, [stranger({ subject: 'Re: Fwd: Referral for a new client' })]);
    const row = kept(env.db)[0] as { id: string };
    const session = sessionFor(env, BANKER);
    const form = await (
      await get(env, session, `/me/outlook/not-logged/${row.id}/relationship`)
    ).text();
    assert.match(form, /name="secondEmail"[^>]*value="lee@cpa-firm\.example"/);
    assert.match(form, /name="secondFirstName"[^>]*value="Lee"/);
    assert.match(form, /name="dealName"[^>]*value="Referral for a new client"/);
    assert.match(form, /Referral source/);
    assert.match(form, /name="unloggedId"/);
    const saved = await post(env, session, '/relationships', {
      companyLegalName: 'Harbor Dental LLC',
      primaryFirstName: 'Sam',
      primaryLastName: 'Rivera',
      secondFirstName: 'Lee',
      secondLastName: 'Parker',
      secondEmail: 'lee@cpa-firm.example',
      unloggedId: row.id,
    });
    assert.equal(saved.status, 303);
    assert.equal(kept(env.db)[0]?.subject, '');
    assert.equal(count(env.db, 'companies'), 1);
  } finally {
    env.server.close();
  }
});

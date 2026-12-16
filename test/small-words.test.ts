import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { activityTitle } from '../src/domain/activity-title.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { ADMIN, BANKER, freshDatabase, run } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

test('an activity is named by its subject, else its notes, never by its kind twice', () => {
  assert.equal(activityTitle({ kind: 'call', subject: 'Rate check', body: null }), 'Rate check');
  assert.equal(
    activityTitle({ kind: 'call', subject: 'Call', body: 'Asked about the equipment line' }),
    'Asked about the equipment line',
  );
  assert.equal(
    activityTitle({
      kind: 'meeting',
      subject: null,
      body: 'one two three four five six seven eight nine',
    }),
    'one two three four five six seven eight…',
  );
  assert.equal(activityTitle({ kind: 'meeting', subject: 'Meeting', body: null }), 'No subject');
});

test('no timeline, activity page or prep sheet reads "Call Call"', async () => {
  const { db, actors, deals, companyId } = buildTeams();
  const call = run(db, actors.northBanker, 'activity.log', {
    kind: 'call',
    body: 'Owner wants to refinance the van',
    dealId: deals.north,
    companyId,
  });
  const paths = [`/deals/${deals.north}`, `/activities/${call.id}`, `/companies/${companyId}/prep`];
  const pages = await crawl(db, actors.northBanker, paths);
  for (const path of paths) {
    const text = pages[path]!.text;
    assert.equal(pages[path]?.status, 200, path);
    assert.match(text, /Owner wants to refinance the van/, path);
    assert.doesNotMatch(text, />\s*Call\s*<\/a\s*>\s*<span class="pill/, path);
    assert.doesNotMatch(text, /call:\s*<\/span>\s*<a[^>]*>\s*call/i, path);
  }
});

function poster(db: ReturnType<typeof freshDatabase>, base: string, actor: Actor) {
  const token = createSession(db, actor.id);
  const csrf = findSession(db, token)?.csrfToken ?? '';
  return async (path: string, page: string, fields: Record<string, string>) => {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        cookie: `crm_session=${token}`,
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'same-origin',
      },
      body: new URLSearchParams({
        _csrf: csrf,
        idempotencyKey: crypto.randomUUID(),
        _form: path,
        _page: page,
        ...fields,
      }),
    });
    return { status: response.status, text: await response.text() };
  };
}

const besideField = (name: string) => new RegExp(`<span class="field-error" id="${name}-error">`);

test('deal, company and contact form errors show beside the field and in the summary', async () => {
  const db = freshDatabase();
  const field = run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label: 'SBA guaranty percent',
    kind: 'number',
    required: true,
    products: ['sba_7a'],
  });
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const post = poster(db, `http://127.0.0.1:${(server.address() as AddressInfo).port}`, BANKER);
    const sba = { pipelineId: pipelineId(db, 'sba'), product: 'sba_7a' };
    const noCompany = await post('/deals', '/deals/new', { companyId: '', ...sba });
    assert.equal(noCompany.status, 400);
    assert.match(noCompany.text, /Couldn&#39;t save: Company is required/);
    assert.match(noCompany.text, besideField('companyId'));
    const companyId = addCompany(db, 'Guaranty Co');
    const missing = await post('/deals', `/deals/new?pipeline=${sba.pipelineId}&product=sba_7a`, {
      companyId,
      ...sba,
    });
    assert.equal(missing.status, 400);
    assert.match(missing.text, /Couldn&#39;t save: SBA guaranty percent/);
    assert.match(missing.text, besideField(`cf_${field.id}`));
    const contact = await post('/contacts', '/contacts/new', { firstName: 'A', email: 'nope' });
    assert.match(contact.text, besideField('email'));
    const company = await post('/companies', '/companies/new', { legalName: '' });
    assert.match(company.text, besideField('legalName'));
  } finally {
    server.close();
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredDateOf } from '../src/dates.ts';
import { dateText } from '../src/domain/time-format.ts';
import { run } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const DAY = 86_400_000;
const stampFromNow = (days: number) => new Date(Date.now() + days * DAY).toISOString();

/** North called two days ago and booked a meeting in five; walled East booked one in two days. */
function setUp() {
  const fixture = buildTeams();
  const { db, actors, deals, companyId } = fixture;
  const called = stampFromNow(-2);
  const booked = stampFromNow(5);
  const link = { companyId, dealId: deals.north };
  run(db, actors.northBanker, 'activity.log', {
    kind: 'call',
    subject: 'Rate check',
    occurredAt: called,
    ...link,
  });
  run(db, actors.northBanker, 'activity.log', {
    kind: 'meeting',
    subject: 'Review',
    occurredAt: booked,
    ...link,
  });
  run(db, actors.eastBanker, 'activity.log', {
    kind: 'meeting',
    subject: 'Walled meeting',
    occurredAt: stampFromNow(2),
    companyId,
  });
  return { ...fixture, called, booked };
}

const dayOf = (stamp: string) => dateText(configuredDateOf(stamp));

test('a meeting after now does not change last contact; it shows as Next meeting', async () => {
  const fixture = setUp();
  const company = `/companies/${fixture.companyId}`;
  const prep = `${company}/prep`;
  const pages = await crawl(fixture.db, fixture.actors.northBanker, [company, prep, '/pipeline']);
  const strip = /<dl class="relationship-strip"[\s\S]*?<\/dl>/.exec(pages[company]!.text)![0];
  assert.match(strip, /2 days ago/);
  assert.match(
    strip,
    new RegExp(`${dayOf(fixture.called)}. Next meeting: ${dayOf(fixture.booked)}`),
  );
  const sheet = pages[prep]!.text;
  assert.equal(pages[prep]!.status, 200);
  const tagOf = (label: string, stamp: string) =>
    new RegExp(`<dt>${label}</dt>\\s*<dd><time datetime="${configuredDateOf(stamp)}">`);
  assert.match(sheet, tagOf('Last contact', fixture.called));
  assert.match(sheet, tagOf('Next meeting', fixture.booked));
  const pipeline = pages['/pipeline']!.text;
  assert.match(pipeline, new RegExp(`<time datetime="${fixture.called}"`));
  assert.doesNotMatch(pipeline, new RegExp(`<time datetime="${fixture.booked}"`));
});

test("walled East's earlier meeting is never another team's Next meeting", async () => {
  const fixture = setUp();
  const company = `/companies/${fixture.companyId}`;
  const page = (await crawl(fixture.db, fixture.actors.southBanker, [company]))[company]!.text;
  assert.match(page, new RegExp(`Next meeting: ${dayOf(fixture.booked)}`));
  assert.doesNotMatch(page, /Walled meeting/);
});

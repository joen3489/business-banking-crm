import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { sightOf } from '../src/auth/sight.ts';
import { configuredToday } from '../src/dates.ts';
import { buildDigest } from '../src/digest/content.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { dueForTouch, touchReason } from '../src/domain/touch.ts';
import { addCompany } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import { crawl } from './sight-harness.ts';

function companyVersion(db: DatabaseSync, id: string): number {
  return (db.prepare('SELECT version FROM companies WHERE id = ?').get(id) as { version: number })
    .version;
}

function ownedCompany(db: DatabaseSync, name: string, tier: string | null, owner = BANKER): string {
  const id = addCompany(db, name);
  db.prepare('UPDATE companies SET owner_id = ? WHERE id = ?').run(owner.id, id);
  if (tier) {
    run(db, owner, 'company.setTier', { id, tier }, companyVersion(db, id));
  }
  return id;
}

function logOn(db: DatabaseSync, companyId: string, kind: string, daysAgo: number): void {
  const occurredAt = `${addDays(configuredToday(), -daysAgo)}T10:00`;
  run(db, BANKER, 'activity.log', { kind, companyId, occurredAt, subject: `${kind} ${daysAgo}` });
}

function dueNames(db: DatabaseSync, owner = BANKER): string[] {
  const rows = dueForTouch(db, sightOf(db, owner), configuredToday(), { ownerId: owner.id });
  return rows.map((row) => row.legal_name);
}

test('a tiered company is due a day after its cadence; notes and untiered companies never count', () => {
  const db = freshDatabase();
  const thirty = ownedCompany(db, 'Thirty Days Co', 'a');
  const thirtyOne = ownedCompany(db, 'Thirty One Days Co', 'a');
  const never = ownedCompany(db, 'Never Called Co', 'c');
  const noted = ownedCompany(db, 'Only Notes Co', 'a');
  const untiered = ownedCompany(db, 'No Tier Co', null);
  logOn(db, thirty, 'call', 30);
  logOn(db, thirtyOne, 'meeting', 31);
  logOn(db, noted, 'note', 1);
  logOn(db, untiered, 'note', 400);
  assert.deepEqual(dueNames(db), ['Never Called Co', 'Only Notes Co', 'Thirty One Days Co']);
  const rows = dueForTouch(db, sightOf(db, BANKER), configuredToday(), { ownerId: BANKER.id });
  const reasons = rows.map((row) => touchReason(row, configuredToday()));
  assert.ok(reasons.includes('31 days since last contact, tier A is 30'), String(reasons));
  assert.ok(reasons.includes('No call, meeting or email yet, tier C is 180'), String(reasons));
  logOn(db, thirtyOne, 'call', 0);
  assert.deepEqual(dueNames(db), ['Never Called Co', 'Only Notes Co']);
  assert.ok(never);
});

test('an admin changes a cadence; nobody else can, and tiers are a choice list', () => {
  const db = freshDatabase();
  const company = ownedCompany(db, 'Cadence Co', 'b');
  logOn(db, company, 'call', 40);
  assert.deepEqual(dueNames(db), []);
  const row = db
    .prepare("SELECT id, version FROM relationship_tier_cadences WHERE tier = 'b'")
    .get() as { id: string; version: number };
  assert.equal(
    statusOf(() =>
      run(db, MANAGER, 'relationshipTier.setCadence', { tier: 'b', cadenceDays: 30 }, row.version),
    ),
    403,
  );
  const stale = () =>
    run(db, ADMIN, 'relationshipTier.setCadence', { tier: 'b', cadenceDays: 30 }, row.version + 1);
  assert.equal(statusOf(stale), 409);
  run(db, ADMIN, 'relationshipTier.setCadence', { tier: 'b', cadenceDays: 30 }, row.version);
  assert.deepEqual(dueNames(db), ['Cadence Co']);
  const bad = () =>
    run(db, BANKER, 'company.setTier', { id: company, tier: 'z' }, companyVersion(db, company));
  assert.equal(statusOf(bad), 400);
  const audit = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'tier_cadence'")
    .get() as { n: number };
  assert.equal(audit.n, 1);
});

/** Today's touch section, the due list and the tier list as the banker reads them. */
async function coveragePages(db: DatabaseSync) {
  const paths = ['/', '/companies?due=1&owner=mine', '/companies?tier=a', '/companies.csv?tier=a'];
  const pages = await crawl(db, BANKER, paths);
  const [today, due, tiered, csv] = paths.map((path) => pages[path]?.text ?? '');
  const section = /Relationships due for a touch \(\d+\)[\s\S]*?<\/section>/.exec(String(today));
  return { touch: section?.[0] ?? '', due: String(due), tiered: String(tiered), csv: String(csv) };
}

test('Today and the Companies filters list the companies due for a touch', async () => {
  const db = freshDatabase();
  ownedCompany(db, 'Overdue Bakery', 'a');
  ownedCompany(db, 'Other Banker Co', 'a', OTHER_BANKER);
  const fine = ownedCompany(db, 'Fresh Call Co', 'a');
  logOn(db, fine, 'call', 2);
  const { touch, due, tiered, csv } = await coveragePages(db);
  assert.match(touch, /Relationships due for a touch \(1\)/);
  assert.match(touch, /Overdue Bakery/);
  assert.match(touch, /No call, meeting or email yet, tier A is 30/);
  assert.doesNotMatch(touch, /Other Banker Co|Fresh Call Co/);
  assert.match(due, />Overdue Bakery<\/a/);
  assert.doesNotMatch(due, />(Other Banker Co|Fresh Call Co)<\/a/);
  assert.match(tiered, /Fresh Call Co/);
  assert.match(csv, /Tier/);
});

test('the digest counts the companies due for a touch', () => {
  const db = freshDatabase();
  ownedCompany(db, 'Overdue Bakery', 'a');
  const digest = buildDigest(db, BANKER, configuredToday(), new Date());
  const touch = digest.sections.find((one) => one.title === 'Relationships due for a touch');
  assert.equal(touch?.items.length, 1);
  assert.match(String(touch?.items[0]?.text), /^Overdue Bakery: No call/);
});

test('a manager sees the companies due grouped by banker on the team view', async () => {
  const db = freshDatabase();
  ownedCompany(db, 'Banker One Co', 'a');
  ownedCompany(db, 'Banker Two Co', 'a', OTHER_BANKER);
  const team = (await crawl(db, MANAGER, ['/?scope=team']))['/?scope=team']?.text ?? '';
  assert.match(team, /Relationships due for a touch \(2\)/);
  assert.match(team, /href="\/companies\?due=1&amp;owner=test-banker">Test Banker \(1\)/);
  assert.match(team, /href="\/companies\?due=1&amp;owner=test-banker-2">Other Banker \(1\)/);
});

test('a relationship team is added and removed with an audit row, and grants no extra sight', async () => {
  const db = freshDatabase();
  const company = ownedCompany(db, 'Team Co', 'a');
  const added = run(db, BANKER, 'companyTeam.add', {
    companyId: company,
    userId: OTHER_BANKER.id,
    role: 'treasury_officer',
    sinceOn: '2026-01-05',
  });
  const page = (await crawl(db, BANKER, [`/companies/${company}`]))[`/companies/${company}`];
  assert.match(page?.text ?? '', /Relationship team/);
  assert.match(page?.text ?? '', /Other Banker/);
  assert.match(page?.text ?? '', /Treasury management officer/);
  const mine = await crawl(db, OTHER_BANKER, ['/companies?team=mine']);
  assert.match(mine['/companies?team=mine']?.text ?? '', /Team Co/);
  const twice = () =>
    run(db, BANKER, 'companyTeam.add', {
      companyId: company,
      userId: OTHER_BANKER.id,
      role: 'treasury_officer',
    });
  assert.equal(statusOf(twice), 409);
  run(db, BANKER, 'companyTeam.remove', { id: added.id }, 1);
  const audits = db
    .prepare(
      "SELECT command FROM audit_log WHERE record_type = 'company_team' AND record_id = ? ORDER BY rowid",
    )
    .all(added.id) as { command: string }[];
  assert.deepEqual(
    audits.map((row) => row.command),
    ['companyTeam.add', 'companyTeam.remove'],
  );
  assert.equal((db.prepare('SELECT count(*) AS n FROM company_team').get() as { n: number }).n, 0);
});

test('a handover offers the leaving banker team places and moves them', () => {
  const db = freshDatabase();
  const company = ownedCompany(db, 'Handover Co', null);
  const kept = ownedCompany(db, 'Already There Co', null);
  run(db, BANKER, 'companyTeam.add', {
    companyId: company,
    userId: BANKER.id,
    role: 'credit_analyst',
  });
  run(db, BANKER, 'companyTeam.add', {
    companyId: kept,
    userId: BANKER.id,
    role: 'branch_contact',
  });
  run(db, BANKER, 'companyTeam.add', {
    companyId: kept,
    userId: OTHER_BANKER.id,
    role: 'branch_contact',
  });
  run(db, MANAGER, 'user.handover', {
    fromId: BANKER.id,
    toId: OTHER_BANKER.id,
    include: ['teamRoles'],
  });
  const rows = db
    .prepare('SELECT company_id, user_id FROM company_team ORDER BY company_id = ?, user_id')
    .all(kept) as { company_id: string; user_id: string }[];
  const moved = rows.filter((row) => row.company_id === company);
  assert.deepEqual(
    moved.map((row) => row.user_id),
    [OTHER_BANKER.id],
  );
  // The receiver already held the place on the other company: the leaver's row stays for a person to sort out.
  assert.equal(rows.filter((row) => row.company_id === kept).length, 2);
});

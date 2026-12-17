import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor, Role } from '../src/auth/actor.ts';
import { SCOPED } from '../src/auth/scope.ts';
import { createSession } from '../src/auth/sessions.ts';
import { ROOT_UNIT_ID } from '../src/auth/sight.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, pipelineId, stageId } from './deal-helpers.ts';
import { addUser, freshDatabase } from './helpers.ts';

const NOW = '2026-12-09T00:00:00.000Z';

/** Everyone in the fixture, by team: North and South are open to each other, East is walled. */
export type TeamsFixture = {
  db: DatabaseSync;
  units: { root: string; north: string; south: string; east: string };
  actors: {
    northBanker: Actor;
    northManager: Actor;
    northAnalyst: Actor;
    southBanker: Actor;
    eastBanker: Actor;
    eastManager: Actor;
  };
  /** One open deal per team, all on the same shared company. */
  deals: { north: string; south: string; east: string };
  companyId: string;
};

export function addUnit(
  db: DatabaseSync,
  name: string,
  parentId: string | null,
  segregated = false,
): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO units (id, parent_id, name, segregated, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, parentId, name, segregated ? 1 : 0, NOW, NOW);
  return id;
}

export function addLink(
  db: DatabaseSync,
  first: string,
  second: string,
  effect: 'share' | 'block',
): void {
  const [unitA, unitB] = first < second ? [first, second] : [second, first];
  db.prepare(
    `INSERT INTO unit_links (id, unit_a_id, unit_b_id, effect, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'test', ?, ?)`,
  ).run(randomUUID(), unitA, unitB, effect, NOW, NOW);
}

/** A user row placed in a unit, built with direct SQL. */
export function addMember(db: DatabaseSync, name: string, role: Role, unitId: string): Actor {
  const actor: Actor = { id: `test-${name}`, name, role };
  addUser(db, actor);
  db.prepare('UPDATE users SET unit_id = ? WHERE id = ?').run(unitId, actor.id);
  return actor;
}

/** An open deal owned by `owner`; the stamping trigger puts it in the owner's unit. */
export function addDealFor(
  db: DatabaseSync,
  companyId: string,
  owner: Actor,
  name: string,
): string {
  const id = randomUUID();
  const pipeline = pipelineId(db);
  const stage = stageId(db, pipeline, 'lead');
  db.prepare(
    `INSERT INTO deals (id, name, company_id, pipeline_id, stage_id, product, probability_bps,
       stage_entered_at, owner_id, origin, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'term_loan', 1000, ?, ?, 'manual', ?, ?, ?)`,
  ).run(id, name, companyId, pipeline, stage, NOW, owner.id, owner.id, NOW, NOW);
  return id;
}

export function buildTeams(): TeamsFixture {
  const db = freshDatabase();
  const root = ROOT_UNIT_ID;
  const north = addUnit(db, 'North', root);
  const south = addUnit(db, 'South', root);
  const east = addUnit(db, 'East', root, true);
  const actors = {
    northBanker: addMember(db, 'north-banker', 'banker', north),
    northManager: addMember(db, 'north-manager', 'manager', north),
    northAnalyst: addMember(db, 'north-analyst', 'analyst', north),
    southBanker: addMember(db, 'south-banker', 'banker', south),
    eastBanker: addMember(db, 'east-banker', 'banker', east),
    eastManager: addMember(db, 'east-manager', 'manager', east),
  };
  const companyId = addCompany(db, 'Shared Co');
  const deals = {
    north: addDealFor(db, companyId, actors.northBanker, 'North deal'),
    south: addDealFor(db, companyId, actors.southBanker, 'South deal'),
    east: addDealFor(db, companyId, actors.eastBanker, 'East deal'),
  };
  return { db, units: { root, north, south, east }, actors, deals, companyId };
}

export type Page = { status: number; text: string };

/** A page whose visit the New menu's Recent list shows: a company, contact, deal or loan. */
const RECORD_PAGE = /^\/(companies|contacts|deals|loans)\/[0-9a-f-]{36}$/;

/** Fetches GET paths over HTTP as a signed-in actor and returns each response. */
export async function crawl(
  db: DatabaseSync,
  actor: Actor,
  paths: readonly string[],
): Promise<Record<string, Page>> {
  const token = createSession(db, actor.id);
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const pages: Record<string, Page> = {};
  try {
    // A first visit to each record page logs the viewer's view, so the New menu's Recent list is
    // already settled and the kept pass compares byte for byte with any later crawl.
    for (const path of paths.filter((item) => RECORD_PAGE.test(item))) {
      await (
        await fetch(base + path, {
          headers: { cookie: `crm_session=${token}` },
          redirect: 'manual',
        })
      ).text();
    }
    for (const path of paths) {
      const response = await fetch(base + path, {
        headers: { cookie: `crm_session=${token}` },
        redirect: 'manual',
      });
      pages[path] = { status: response.status, text: await response.text() };
    }
  } finally {
    server.close();
  }
  return pages;
}

const SCOPED_USE = new RegExp(
  `\\b(FROM|JOIN|UPDATE|INTO)\\s+(${Object.keys(SCOPED).join('|')})\\b`,
  'i',
);

/**
 * Runs `action` and returns every SQL statement that touches a scoped table without a `/*sight:`
 * marker (from `visibleSql`, or `SIGHT_CHECKED` for SQL keyed by an id already checked).
 */
export async function unguardedSql(db: DatabaseSync, action: () => unknown): Promise<string[]> {
  const found: string[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    if (SCOPED_USE.test(sql) && !sql.includes('/*sight:')) {
      found.push(sql.replace(/\s+/g, ' ').trim());
    }
    return prepare(sql);
  }) as typeof db.prepare;
  try {
    await action();
  } finally {
    db.prepare = prepare;
  }
  return found;
}

/**
 * A new call, meeting or note form prefills "When" with the current minute
 * (`utcToLocalInput(new Date()...)` in `timeline-forms.ts` and `activity-new.ts`): the wall clock,
 * never record data. Two crawls that straddle a minute boundary must not count it as a change.
 * The hidden `occurredAtShown` copy of it is blanked the same way. Only the fields inside a form
 * posting to `/activities/log/` are blanked; an edit form shows the
 * activity's own stored time and is compared byte for byte.
 */
const LOG_FORM_WHEN =
  /(action="\/activities\/log\/(?:call|meeting|note)"(?:(?!<\/form>)[^])*?name="occurredAt"[^>]*?value=")\d{4}-\d\d-\d\dT\d\d:\d\d"/g;

/** The hidden copy of that prefilled minute, which tells the server the When was left alone. */
const LOG_FORM_WHEN_SHOWN =
  /(action="\/activities\/log\/(?:call|meeting|note)"(?:(?!<\/form>)[^])*?name="occurredAtShown"[^>]*?value=")\d{4}-\d\d-\d\dT\d\d:\d\d"/g;

/** The page with the log forms' prefilled current minute replaced by `NOW`. */
export function steadyLogClock(text: string): string {
  return text.replace(LOG_FORM_WHEN, '$1NOW"').replace(LOG_FORM_WHEN_SHOWN, '$1NOW"');
}

import type { DatabaseSync } from 'node:sqlite';
import { requireVisible, visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { configuredDateOf } from '../../dates.ts';
import { happenedSql, lastContactSql, nextMeetingSql } from '../../domain/last-contact.ts';
import { COMPANY_ROLES, DEAL_ROLES, PRODUCT_FAMILIES, labelOf } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { sourceLine } from '../../insights/format.ts';
import { insightsFor } from '../../insights/rules.ts';
import { TREASURY_FAMILY } from '../../domain/holdings.ts';
import { teamOf } from '../../domain/company-team.ts';
import type { TeamMember } from '../../domain/company-team.ts';
import { basketOf } from './share-of-basket.ts';
import type { Insight, InsightData } from '../../insights/rules.ts';
import { daysBetween } from './deal-data.ts';
import { depositsOf, industryOf, maturitiesOf, profileLines, revenueOf } from './prep-facts.ts';
import type { CompanyFigures, IndustryContent, ProfileLine } from './prep-facts.ts';
import { householdFigures, relatedCompanies, totalOf } from './related-data.ts';
import { exposureOf } from './exposure-data.ts';
import type { Exposure } from './exposure-data.ts';
import { openTasksFor } from './task-data.ts';
import type { TaskListRow } from './task-data.ts';

type PrepCompany = Record<string, string | number | null> & {
  id: string;
  legal_name: string;
  owner_id: string | null;
  owner_name: string | null;
  member_since: string | null;
};

type Person = { id: string; name: string };
type Reachable = Person & { email: string | null; phone: string | null };
export type PrepMeeting = {
  id: string;
  subject: string;
  startAt: string;
  minutes: number | null;
  contacts: Reachable[];
  crmSide: Person[];
};
export type PrepDeal = {
  id: string;
  name: string;
  stage_name: string;
  amount_cents: number | null;
  expected_close_on: string | null;
  next_step: string | null;
  next_step_on: string | null;
  daysInStage: number;
};
export type PrepActivity = {
  id: string;
  kind: string;
  occurred_at: string;
  subject: string | null;
  body: string | null;
};
export type PrepPerson = {
  id: string;
  name: string;
  title: string | null;
  roles: string[];
  attending: boolean;
};

/** The companies tied to this one and what the viewer may see of the household's book. */
export type PrepRelated = {
  companies: { id: string; name: string }[];
  householdCents: number;
};

export type Prep = {
  related: PrepRelated | null;
  /** Total exposure across the company, its related companies and shared guarantors. */
  exposure: Exposure;
  company: PrepCompany;
  today: string;
  meeting: PrepMeeting | null;
  insights: Insight[];
  profile: ProfileLine[];
  deals: PrepDeal[];
  activities: PrepActivity[];
  tasks: TaskListRow[];
  people: PrepPerson[];
  industry: IndustryContent | null;
  /** The last call, meeting or email that has happened, and the next meeting still to come. */
  contact: { last: string | null; next: string | null };
  /** The relationship team beside the manager, as the viewer may see it. */
  team: TeamMember[];
};

/** A contact's primary email or phone (the kind is the query's next `?`). */
const REACH = `(SELECT value FROM contact_methods m WHERE m.contact_id = p.id AND m.kind = ?
                ORDER BY m.is_primary DESC, m.created_at LIMIT 1)`;

function loadCompany(db: DatabaseSync, id: string): PrepCompany {
  const company = db
    .prepare(
      `SELECT c.*, u.display_name AS owner_name,
         (SELECT m.opened_on FROM memberships m
          WHERE m.company_id = c.id AND m.closed_on IS NULL AND m.archived_at IS NULL) AS member_since
       FROM companies c LEFT JOIN users u ON u.id = c.owner_id WHERE c.id = ?`,
    )
    .get(id) as PrepCompany | undefined;
  if (!company) {
    throw new AppError(404, 'Company not found');
  }
  return company;
}

/**
 * The meeting the sheet was opened from. It must be a visible, uncancelled meeting linked to this
 * company; any other id answers 404 as if there were no such meeting. The CRM side is whoever logged
 * it, and the official RM when the RM's own calendar holds it (a name, never a connection).
 */
function loadMeeting(db: DatabaseSync, sight: Sight, companyId: string, id: string): PrepMeeting {
  const row = requireVisible<{
    id: string;
    kind: string;
    subject: string | null;
    occurred_at: string;
    duration_minutes: number | null;
    created_by: string;
    hidden_at: string | null;
  }>(db, sight, 'activities', id, 'Meeting');
  const linked = db
    .prepare(
      `SELECT 1 FROM activity_links l
       WHERE l.activity_id = ? AND l.company_id = ? AND ${visibleSql(sight, 'activity_links', 'l')}`,
    )
    .get(id, companyId);
  if (row.kind !== 'meeting' || row.hidden_at !== null || !linked) {
    throw new AppError(404, 'Meeting not found');
  }
  const contacts = db
    .prepare(
      `SELECT p.id, p.display_name AS name, ${REACH} AS email, ${REACH} AS phone
       FROM activity_links l JOIN contacts p ON p.id = l.contact_id
       WHERE l.activity_id = ? AND ${visibleSql(sight, 'activity_links', 'l')}
       ORDER BY l.rowid`,
    )
    .all('email', 'phone', id) as Reachable[];
  const crmSide = db
    .prepare(
      `SELECT u.id, u.display_name AS name FROM users u
       WHERE u.id = ? OR u.id = ?
       ORDER BY u.display_name COLLATE NOCASE`,
    )
    .all(
      row.created_by,
      officialRmOnCalendar(db, sight, companyId, id) ?? row.created_by,
    ) as Person[];
  return {
    id,
    subject: row.subject ?? 'Meeting',
    startAt: row.occurred_at,
    minutes: row.duration_minutes,
    contacts,
    crmSide,
  };
}

/**
 * The official RM's id when the RM's own calendar connection holds this meeting, else null. It asks
 * one yes or no about one user, the company's RM, and reads no other banker's connection or name.
 */
function officialRmOnCalendar(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
  activityId: string,
): string | null {
  const row = db
    .prepare(
      `SELECT c.owner_id AS id FROM companies c
       WHERE c.id = ? AND c.owner_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM calendar_events e JOIN mail_connections k ON k.id = e.connection_id
         WHERE e.activity_id = ? AND e.cancelled = 0 AND k.user_id = c.owner_id
           AND ${visibleSql(sight, 'calendar_events', 'e')})`,
    )
    .get(companyId, activityId) as { id: string } | undefined;
  return row?.id ?? null;
}

function loadDeals(db: DatabaseSync, sight: Sight, companyId: string, today: string): PrepDeal[] {
  const rows = db
    .prepare(
      `SELECT d.id, d.name, s.name AS stage_name, d.amount_cents, d.expected_close_on,
              d.next_step, d.next_step_on, d.stage_entered_at
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.company_id = ? AND d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY d.expected_close_on IS NULL, d.expected_close_on, d.id`,
    )
    .all(companyId) as (Omit<PrepDeal, 'daysInStage'> & { stage_entered_at: string })[];
  return rows.map(({ stage_entered_at: entered, ...deal }) => ({
    ...deal,
    daysInStage: daysBetween(entered, today),
  }));
}

/** The latest past activity on the company, its deals or its current people, `limit` at most. */
function loadActivities(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
  limit: number,
): PrepActivity[] {
  return db
    .prepare(
      `SELECT a.id, a.kind, a.occurred_at, a.subject, a.body FROM activities a
       WHERE a.hidden_at IS NULL AND ${happenedSql('a')} AND ${visibleSql(sight, 'activities', 'a')}
         AND EXISTS (
           SELECT 1 FROM activity_links l
           WHERE l.activity_id = a.id AND ${visibleSql(sight, 'activity_links', 'l')}
             AND (l.company_id = ?
               OR l.deal_id IN (SELECT sd.id FROM deals sd
                 WHERE sd.company_id = ? AND ${visibleSql(sight, 'deals', 'sd')})
               OR l.contact_id IN (SELECT cc.contact_id FROM company_contacts cc
                 WHERE cc.company_id = ? AND cc.ended_on IS NULL)))
       ORDER BY a.occurred_at DESC, a.id LIMIT ?`,
    )
    .all(companyId, companyId, companyId, limit) as PrepActivity[];
}

function loadPeople(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
  meeting: PrepMeeting | null,
): { people: PrepPerson[]; dealRoles: Map<string, string[]> } {
  const people = db
    .prepare(
      `SELECT p.id, p.display_name AS name, p.title, cc.role FROM company_contacts cc
       JOIN contacts p ON p.id = cc.contact_id
       WHERE cc.company_id = ? AND cc.ended_on IS NULL AND p.archived_at IS NULL
       ORDER BY p.display_name COLLATE NOCASE, p.id`,
    )
    .all(companyId) as { id: string; name: string; title: string | null; role: string }[];
  const roles = db
    .prepare(
      `SELECT dc.contact_id, dc.role, d.name AS deal_name FROM deal_contacts dc
       JOIN deals d ON d.id = dc.deal_id
       WHERE d.company_id = ? AND ${visibleSql(sight, 'deal_contacts', 'dc')}
         AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY dc.created_at, dc.role`,
    )
    .all(companyId) as { contact_id: string; role: string; deal_name: string }[];
  const dealRoles = new Map<string, string[]>();
  for (const role of roles) {
    dealRoles.set(role.contact_id, [...(dealRoles.get(role.contact_id) ?? []), role.role]);
  }
  const attending = new Set(meeting?.contacts.map((person) => person.id));
  return {
    dealRoles,
    people: people.map((person) => ({
      id: person.id,
      name: person.name,
      title: person.title,
      attending: attending.has(person.id),
      roles: [
        labelOf(COMPANY_ROLES, person.role),
        ...(dealRoles.get(person.id) ?? []).map((role) => `${labelOf(DEAL_ROLES, role)} (deal)`),
      ],
    })),
  };
}

function loadContact(db: DatabaseSync, sight: Sight, companyId: string): Prep['contact'] {
  return db
    .prepare(
      `SELECT ${lastContactSql('company', 'c.id', sight)} AS last,
              ${nextMeetingSql('company', 'c.id', sight)} AS next
       FROM companies c WHERE c.id = ?`,
    )
    .get(companyId) as Prep['contact'];
}

function loadRelated(db: DatabaseSync, sight: Sight, companyId: string): PrepRelated | null {
  const related = relatedCompanies(db, sight, companyId);
  if (related.length === 0) {
    return null;
  }
  return {
    companies: related.map((row) => ({ id: row.companyId, name: row.name })),
    householdCents: totalOf(householdFigures(db, sight, companyId, related)),
  };
}

type Loaded = Omit<Prep, 'insights' | 'profile' | 'tasks' | 'exposure' | 'team'> & {
  openLoans: number;
  maturities: InsightData['maturities'];
  dealRoles: Map<string, string[]>;
};

/** What the rules compare: figures, dates and people, each already read through the viewer's sight. */
function insightData(db: DatabaseSync, sight: Sight, found: Loaded): InsightData {
  const { company, industry, meeting } = found;
  return {
    today: found.today,
    revenue: revenueOf(db, company.id, company as unknown as CompanyFigures),
    deposits: depositsOf(db, sight, company.id),
    industry: industry?.outlook
      ? {
          outlook: industry.outlook,
          name: industry.title || `NAICS ${industry.naics}`,
          source: sourceLine('Vertical IQ', configuredDateOf(industry.fetched_at)),
        }
      : null,
    maturities: found.maturities,
    hasWork: found.deals.length > 0 || found.openLoans > 0,
    lastActivityOn: found.activities[0] ? configuredDateOf(found.activities[0].occurred_at) : null,
    openDeals: found.deals.map((deal) => ({
      name: deal.name,
      stage: deal.stage_name,
      daysInStage: deal.daysInStage,
    })),
    officialRm: company.owner_id ? { id: company.owner_id, name: company.owner_name ?? '' } : null,
    meeting: meeting ? { crmSide: meeting.crmSide } : null,
    people: found.people.map((person) => ({
      title: person.title,
      dealRoles: found.dealRoles.get(person.id) ?? [],
    })),
    holdings: holdingsData(db, sight, company.id, found.today),
  };
}

/** What the "No treasury products" rule reads: held families, and treasury held or open. */
function holdingsData(db: DatabaseSync, sight: Sight, companyId: string, today: string) {
  const basket = basketOf(db, sight, companyId, today);
  const families = [...basket.held.keys()];
  const sources = new Set([...basket.held.values()].flat().map((holding) => holding.source));
  return {
    held: families.map((family) => labelOf(PRODUCT_FAMILIES, family)),
    treasury: basket.held.has(TREASURY_FAMILY),
    treasuryDealOpen: basket.deals.some((deal) => deal.family === TREASURY_FAMILY),
    source: [...sources].join('; ') || 'CRM',
  };
}

/**
 * Everything the prep sheet shows, read through the viewer's sight; a hidden record is never loaded.
 * The sheet lists five activities; the relationship summary asks for ten.
 */
export function loadPrep(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
  meetingId: string | null,
  today: string,
  activityLimit = 5,
): Prep {
  const company = loadCompany(db, companyId);
  const meeting = meetingId ? loadMeeting(db, sight, companyId, meetingId) : null;
  const naics = typeof company.naics_code === 'string' ? company.naics_code : null;
  const loans = maturitiesOf(db, sight, companyId);
  const { people, dealRoles } = loadPeople(db, sight, companyId, meeting);
  const found: Loaded = {
    company,
    today,
    meeting,
    deals: loadDeals(db, sight, companyId, today),
    activities: loadActivities(db, sight, companyId, activityLimit),
    people,
    dealRoles,
    industry: industryOf(db, naics),
    related: loadRelated(db, sight, companyId),
    contact: loadContact(db, sight, companyId),
    maturities: loans.loans,
    openLoans: loans.openLoans,
  };
  return {
    ...found,
    insights: insightsFor(insightData(db, sight, found)),
    profile: profileLines(db, companyId, company),
    tasks: openTasksFor(db, sight, 'companyId', companyId),
    exposure: exposureOf(db, sight, companyId),
    team: teamOf(db, sight, companyId),
  };
}

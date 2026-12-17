import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { COMPANY_ROLES, labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, eventPath, referralSourcePath } from '../paths.ts';
import { longDate } from './record-layout.ts';

type MetAt = { id: string; name: string; held_on: string };

/** The events where the viewer can see this person was met, newest first. */
export function eventsMetAt(db: DatabaseSync, actor: Actor, contactId: string): MetAt[] {
  const sight = sightOf(db, actor);
  return db
    .prepare(
      `SELECT DISTINCT e.id, e.name, e.held_on FROM activities a
       JOIN activity_links l ON l.activity_id = a.id AND l.contact_id = ?
       JOIN events e ON e.id = a.event_id
       WHERE a.hidden_at IS NULL
         AND ${visibleSql(sight, 'activities', 'a')} AND ${visibleSql(sight, 'activity_links', 'l')}
       ORDER BY e.held_on DESC, e.name COLLATE NOCASE, e.id LIMIT 3`,
    )
    .all(contactId) as MetAt[];
}

type Firm = { id: string; name: string };

/** The referral sources the person stands for, or that their current company stands for. */
export function referralFirmsOf(db: DatabaseSync, contactId: string): Firm[] {
  return db
    .prepare(
      `SELECT r.id, r.name FROM referral_sources r
       WHERE r.contact_id = ?1
          OR r.company_id IN (SELECT company_id FROM company_contacts
                              WHERE contact_id = ?1 AND ended_on IS NULL)
       ORDER BY r.name COLLATE NOCASE, r.id`,
    )
    .all(contactId) as Firm[];
}

function joined(parts: SafeHtml[]): SafeHtml[] {
  return parts.map((part, index) => (index === 0 ? part : html`, ${part}`));
}

/**
 * "Met at Chamber of Commerce breakfast, Dec 4, 2026 · Referral source: Okafor and Lindqvist CPAs"
 * under the person's name. Empty when neither applies.
 */
export function contactConnections(
  db: DatabaseSync,
  actor: Actor,
  contactId: string,
): SafeHtml | '' {
  const events = eventsMetAt(db, actor, contactId).map(
    (event) => html`<a href="${eventPath(event.id)}">${event.name}</a>, ${longDate(event.held_on)}`,
  );
  const firms = referralFirmsOf(db, contactId).map(
    (firm) => html`<a href="${referralSourcePath(firm.id)}">${firm.name}</a>`,
  );
  const parts = [
    events.length ? html`<span>Met at ${joined(events)}</span>` : '',
    firms.length ? html`<span>Referral source: ${joined(firms)}</span>` : '',
  ].filter((part) => part !== '');
  if (parts.length === 0) {
    return '';
  }
  return html`<span class="record-connections"
    >${parts.map((part, index) => (index === 0 ? part : html` · ${part}`))}</span
  >`;
}

type Colleague = {
  id: string;
  display_name: string;
  title: string | null;
  role: string;
  company_id: string;
  legal_name: string;
};

const COLLEAGUES_SHOWN = 5;

/** Other current people at each company this person works at now. */
function colleaguesOf(db: DatabaseSync, contactId: string): Colleague[] {
  return db
    .prepare(
      `SELECT k.id, k.display_name, k.title, other.role, c.id AS company_id, c.legal_name
       FROM company_contacts mine
       JOIN companies c ON c.id = mine.company_id
       JOIN company_contacts other ON other.company_id = mine.company_id
         AND other.ended_on IS NULL AND other.contact_id <> mine.contact_id
       JOIN contacts k ON k.id = other.contact_id AND k.archived_at IS NULL
       WHERE mine.contact_id = ? AND mine.ended_on IS NULL
       ORDER BY c.legal_name COLLATE NOCASE, c.id, k.display_name COLLATE NOCASE, k.id`,
    )
    .all(contactId) as Colleague[];
}

function colleagueLine(companyId: string, people: Colleague[]): SafeHtml {
  const first = people[0]!;
  const shown = people
    .slice(0, COLLEAGUES_SHOWN)
    .map(
      (person) =>
        html`<a href="${contactPath(person.id)}">${person.display_name}</a>
          (${person.title ?? labelOf(COMPANY_ROLES, person.role)})`,
    );
  const more = people.length - COLLEAGUES_SHOWN;
  const rest =
    more > 0 ? html` and <a href="${companyPath(companyId)}#sec-people">${more} more</a>` : '';
  return html`<p class="colleagues">
    Also at <a href="${companyPath(companyId)}">${first.legal_name}</a>: ${joined(shown)}${rest}
  </p>`;
}

/** "Also at Tallgrass Farm Supply: Delia Voss (CFO)", one line per company; empty when alone. */
export function colleaguesLines(db: DatabaseSync, contactId: string): SafeHtml[] {
  const byCompany = new Map<string, Colleague[]>();
  for (const person of colleaguesOf(db, contactId)) {
    byCompany.set(person.company_id, [...(byCompany.get(person.company_id) ?? []), person]);
  }
  return [...byCompany].map(([companyId, people]) => colleagueLine(companyId, people));
}

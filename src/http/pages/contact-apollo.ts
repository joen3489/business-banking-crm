import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { configuredDateOf } from '../../dates.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { canWrite } from './directory-widgets.ts';
import { card, pill } from './layout-widgets.ts';
import { addDetails, longDate } from './record-layout.ts';
import { postForm, textAreaField } from './widgets.ts';

export const FOUND_BY_APOLLO = 'Found by Apollo, not yet met';

type Found = {
  id: string;
  version: number;
  found_by: string | null;
  found_by_user: string | null;
  met_at: string | null;
  met_by: string | null;
  business_purpose: string | null;
  purpose_by: string | null;
  purpose_at: string | null;
  linkedin_url: string | null;
  city: string | null;
  state: string | null;
  created_at: string;
};

type Match = {
  found_name: string;
  found_title: string;
  reason: string;
  created_at: string;
  company_id: string;
  legal_name: string;
  started_by: string;
};

const nameOf = (db: DatabaseSync, id: string | null): string => {
  const user = db.prepare('SELECT display_name FROM users WHERE id = ?').get(id ?? '') as
    { display_name: string } | undefined;
  return user?.display_name ?? 'Enrichment lookup';
};

/** The pill that marks a contact Apollo found until a banker has met them. */
export function apolloMarker(contact: {
  found_by: string | null;
  met_at: string | null;
}): SafeHtml {
  return contact.found_by === 'apollo' && !contact.met_at ? pill(FOUND_BY_APOLLO, 'warn') : html``;
}

function actions(contact: Found): SafeHtml {
  const base = contactPath(contact.id);
  const met = contact.met_at
    ? ''
    : postForm(`${base}/met`, 'Mark as met', [], contact.version, { variant: 'secondary' });
  const purpose = addDetails({
    id: 'business-purpose',
    summary: contact.business_purpose ? 'Change the business purpose' : 'Record a business purpose',
    formAction: `${base}/purpose`,
    body: postForm(
      `${base}/purpose`,
      'Save purpose',
      [textAreaField('Why we are contacting them (10 to 500 characters)', 'reason', '', 500, 3)],
      contact.version,
    ),
  });
  return html`${met}${purpose}`;
}

function status(db: DatabaseSync, contact: Found): SafeHtml {
  const lines = [
    html`<li>
      Found by Apollo in a lookup by ${nameOf(db, contact.found_by_user)},
      ${longDate(configuredDateOf(contact.created_at))}.
    </li>`,
  ];
  if (contact.met_at) {
    lines.push(
      html`<li>
        Marked as met by ${nameOf(db, contact.met_by)},
        ${longDate(configuredDateOf(contact.met_at))}.
      </li>`,
    );
  }
  if (contact.business_purpose && contact.purpose_at) {
    lines.push(
      html`<li>
        Business purpose recorded by ${nameOf(db, contact.purpose_by)},
        ${longDate(configuredDateOf(contact.purpose_at))}: ${contact.business_purpose}
      </li>`,
    );
  }
  return html`<ul>
    ${lines}
  </ul>`;
}

function matchesList(db: DatabaseSync, contactId: string): SafeHtml | '' {
  const rows = db
    .prepare(
      `SELECT m.found_name, m.found_title, m.reason, m.created_at, m.company_id, c.legal_name,
              l.started_by
       FROM contact_possible_matches m JOIN companies c ON c.id = m.company_id
       JOIN enrichment_lookups l ON l.id = m.lookup_id
       WHERE m.contact_id = ? ORDER BY m.created_at DESC, m.id LIMIT 20`,
    )
    .all(contactId) as Match[];
  if (rows.length === 0) {
    return '';
  }
  const items = rows.map((row) => {
    const same = row.reason === 'email' ? 'the same work email' : 'the same Apollo person';
    const who = row.found_name
      ? `${row.found_name}, ${row.found_title}`
      : row.found_title || 'A person';
    return html`<li>
      Possible match: Apollo found ${who} at
      <a href="${companyPath(row.company_id)}">${row.legal_name}</a>
      with ${same}, in a lookup by ${nameOf(db, row.started_by)} on
      ${longDate(configuredDateOf(row.created_at))}. Nothing was created or merged.
    </li>`;
  });
  return html`<h3>Possible match</h3>
    <ul>
      ${items}
    </ul>`;
}

function foundBody(db: DatabaseSync, actor: Actor, contact: Found): SafeHtml {
  const cleared = contact.met_at || contact.business_purpose;
  const hint = cleared
    ? html``
    : html`<p class="sub">
        This contact cannot be put in a sequence until you mark them as met or record a business
        purpose. Writing to them one to one is not blocked.
      </p>`;
  const change = canWrite(actor) ? actions(contact) : html``;
  return html`<p>${apolloMarker(contact)}</p>
    ${status(db, contact)}${hint}${change}`;
}

/**
 * The "Found by Apollo" card: the marker, who found them and when, how they were cleared for a
 * sequence (met, or a business purpose), and any Possible match notes. Anyone who may edit the
 * contact sees Mark as met and Record a business purpose. A contact Apollo did not find with no
 * note has no card.
 */
export function apolloContactCard(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(id) as Found | undefined;
  const notes = matchesList(db, id);
  const found = contact?.found_by === 'apollo';
  if (!contact || (!found && notes === '')) {
    return html``;
  }
  const body = found ? foundBody(db, actor, contact) : html``;
  return card(found ? 'Found by Apollo' : 'Possible match', html`${body}${notes}`);
}

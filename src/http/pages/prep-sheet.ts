import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { onOwnCalendar } from '../../commands/after-meeting-target.ts';
import { configuredToday } from '../../dates.ts';
import { breadcrumb, recordTitle } from './record-layout.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { isManager } from './directory-widgets.ts';
import { pageHeader } from './layout-widgets.ts';
import { loadPrep } from './prep-data.ts';
import {
  activitySection,
  dealsSection,
  headerSection,
  industrySection,
  peopleSection,
  profileSection,
  talkingPointsSection,
} from './prep-sections.ts';
import { relationshipNotes } from './prospect-flag.ts';
import { companyTableauPanel } from './tableau-panel.ts';

/** "Log this meeting": the sheet for the Outlook meeting on the viewer's calendar, else for the company. */
function logLink(db: DatabaseSync, actor: Actor, companyId: string, meetingId: string | null) {
  const origin = meetingId
    ? (db.prepare(`SELECT ${SIGHT_CHECKED} origin FROM activities WHERE id = ?`).get(meetingId) as
        { origin: string } | undefined)
    : undefined;
  const onCalendar = origin?.origin === 'outlook' && onOwnCalendar(db, actor, meetingId!);
  const href = onCalendar
    ? `/meetings/after?activity=${encodeURIComponent(meetingId!)}`
    : `/meetings/after?company=${encodeURIComponent(companyId)}`;
  const label = meetingId ? 'Log this meeting' : 'Log a meeting';
  return actor.role === 'analyst' ? '' : html`<a class="button small" href="${href}">${label}</a>`;
}

/**
 * The meeting prep sheet of one company, or of one meeting at it: a phone-first page whose sections
 * are in the order a banker reads them on the way in. Everything is read through the viewer's sight,
 * so a team's walled work and walled loan facts never appear on another team's sheet.
 */
export function prepSheetPage(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
  meetingId: string | null,
): SafeHtml {
  const prep = loadPrep(db, sightOf(db, actor), companyId, meetingId, configuredToday());
  const { company } = prep;
  const notes = relationshipNotes(db, actor, companyId);
  const book = companyTableauPanel(db, actor, companyId);
  const companyPage = html`<a class="button small" href="${companyPath(company.id)}"
    >Company page</a
  >`;
  const summary = html`<a
    class="button small"
    href="${companyPath(company.id, '/prep?view=summary')}"
    >Relationship summary</a
  >`;
  const back = html`${logLink(db, actor, company.id, prep.meeting?.id ?? null)} ${summary}
  ${companyPage}`;
  const crumb = breadcrumb('Companies', '/companies', 'Meeting prep', {
    label: company.legal_name,
    href: companyPath(company.id),
  });
  return layout(
    recordTitle('Meeting prep', company.legal_name),
    html`${crumb} ${pageHeader(`Prep: ${company.legal_name}`, prep.meeting?.subject, back)}
      <div class="prep">
        ${headerSection(prep)} ${talkingPointsSection(prep, notes)} ${profileSection(prep)} ${book}
        ${dealsSection(prep)} ${activitySection(prep)} ${peopleSection(prep)}
        <div id="industry">${industrySection(prep, isManager(actor))}</div>
      </div>`,
  );
}

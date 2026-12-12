import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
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
  const back = html`<a class="button small" href="${companyPath(company.id)}">Company page</a>`;
  return layout(
    `Prep: ${company.legal_name}`,
    html`${pageHeader(`Prep: ${company.legal_name}`, prep.meeting?.subject, back)}
      <div class="prep">
        ${headerSection(prep)} ${talkingPointsSection(prep, notes)} ${profileSection(prep)} ${book}
        ${dealsSection(prep)} ${activitySection(prep)} ${peopleSection(prep)}
        <div id="industry">${industrySection(prep, isManager(actor))}</div>
      </div>`,
  );
}

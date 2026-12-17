import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { REVIEW_SUBJECT } from '../../domain/relationship-review.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { whenFromToday } from './company-key-dates.ts';
import { pill } from './layout-widgets.ts';
import { foldCard } from './phone-fold.ts';
import { addDetails, summaryList } from './record-layout.ts';
import { dateField, postForm } from './widgets.ts';
import { dateTag, dayTag } from './when.ts';

/** The latest relationship review logged on the company that the viewer can see. */
export function lastReviewOf(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
): { id: string; occurred_at: string; owner: string | null } | null {
  const row = db
    .prepare(
      `SELECT a.id, a.occurred_at, u.display_name AS owner FROM activities a
       LEFT JOIN users u ON u.id = a.created_by
       WHERE a.kind = 'note' AND a.hidden_at IS NULL AND a.subject LIKE ?
         AND ${visibleSql(sight, 'activities', 'a')}
         AND EXISTS (SELECT 1 FROM activity_links l WHERE l.activity_id = a.id AND l.company_id = ?
           AND ${visibleSql(sight, 'activity_links', 'l')})
       ORDER BY a.occurred_at DESC, a.id LIMIT 1`,
    )
    .get(`${REVIEW_SUBJECT}%`, companyId) as
    { id: string; occurred_at: string; owner: string | null } | undefined;
  return row ?? null;
}

function nextValue(nextOn: string | null, today: string): SafeHtml | string {
  if (!nextOn) {
    return 'Not set';
  }
  const tone = nextOn < today ? 'bad' : 'neutral';
  return html`${dateTag(nextOn)} ${pill(whenFromToday(nextOn, today), tone)}`;
}

/** "Change the date": sets or clears the next review without logging one. */
function dateForm(company: { id: string; next_review_on: string | null; version: number }) {
  const action = companyPath(company.id, '/next-review');
  return addDetails({
    id: 'next-review',
    summary: 'Change the review date',
    formAction: action,
    body: postForm(
      action,
      'Save date',
      [dateField('Next review', 'nextReviewOn', company.next_review_on ?? '')],
      company.version,
    ),
  });
}

/**
 * "Relationship review" in the company's side column: the next review date, the last review logged
 * and the buttons that start a review or open the relationship summary to print.
 */
export function reviewCard(
  db: DatabaseSync,
  actor: Actor,
  company: { id: string; next_review_on: string | null; version: number },
): SafeHtml {
  const today = configuredToday();
  const last = lastReviewOf(db, sightOf(db, actor), company.id);
  const lastValue = last
    ? html`<a href="/activities/${encodeURIComponent(last.id)}">${dayTag(last.occurred_at)}</a>${
          last.owner ? `, ${last.owner}` : ''
        }`
    : 'None logged';
  const start =
    actor.role === 'analyst'
      ? ''
      : html`<a class="button small primary" href="${companyPath(company.id, '/review')}"
          >Start review</a
        >`;
  const summary = html`<a
    class="button small"
    href="${companyPath(company.id, '/prep?view=summary')}"
    >Relationship summary</a
  >`;
  return html`<div id="review">
    ${foldCard(
      'Relationship review',
      html`${summaryList([
          { label: 'Next review', value: nextValue(company.next_review_on, today) },
          { label: 'Last review', value: lastValue },
        ])}
        <p class="card-link">${start} ${summary}</p>
        ${actor.role === 'analyst' ? '' : dateForm(company)}`,
    )}
  </div>`;
}

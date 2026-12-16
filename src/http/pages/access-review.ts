import type { DatabaseSync } from 'node:sqlite';
import { INACTIVE_DAYS, accessReviewPeople, lastAccessReview } from '../../domain/access-review.ts';
import type { ReviewedPerson } from '../../domain/access-review.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, csvButton, listCard, pageHeader, pill, words } from './layout-widgets.ts';
import { postForm, table, textAreaField } from './widgets.ts';
import { dayTag, whenTag, zoneNote } from './when.ts';

const INACTIVE_LABEL = `Inactive over ${INACTIVE_DAYS} days`;

function personRow(person: ReviewedPerson): SafeHtml {
  const status = person.status === 'active' ? '' : pill('Disabled', 'warn');
  const inactive = person.inactive ? pill(INACTIVE_LABEL, 'bad') : '';
  return html`<tr>
    <td>
      <strong>${person.name}</strong> ${status} ${inactive}<br /><span class="muted"
        >${person.email}</span
      >
    </td>
    <td>${pill(words(person.role))}</td>
    <td>${person.team}</td>
    <td>${person.walls.length > 0 ? person.walls.join(', ') : 'None'}</td>
    <td>${person.lastSignInAt ? whenTag(person.lastSignInAt) : 'Never'}</td>
    <td>${dayTag(person.createdAt)}</td>
  </tr>`;
}

function lastReviewCard(db: DatabaseSync): SafeHtml {
  const last = lastAccessReview(db);
  if (!last) {
    return card('Last review', html`<p>Not reviewed yet.</p>`);
  }
  const note = last.note ? html`<p>Note: ${last.note}</p>` : '';
  return card(
    'Last review',
    html`<p><strong>Reviewed by ${last.reviewedBy}, on ${dayTag(last.at)}.</strong></p>
      ${note}`,
  );
}

function markForm(): SafeHtml {
  return postForm(
    '/admin/access-review',
    'Mark reviewed',
    [textAreaField('Note (optional)', 'note', '', 1000)],
    undefined,
    { variant: 'primary' },
  );
}

/** Admins only: everyone who can sign in, what they see, and the sign-off that someone checked. */
export function accessReviewPage(db: DatabaseSync, now: string): SafeHtml {
  const people = accessReviewPeople(db, now);
  const inactive = people.filter((person) => person.inactive).length;
  const headers = ['Person', 'Role', 'Team', 'Sees into walled teams', 'Last sign-in', 'Created'];
  const list = table(headers, people.map(personRow), 'No users yet.');
  return layout(
    'Access review',
    html`${pageHeader(
        'Access review',
        'Who has access, what they see, and who checked',
        csvButton('/admin/access-review.csv'),
      )}
      ${lastReviewCard(db)}
      ${card(
        'Mark reviewed',
        html`<p>
            ${people.length} people, ${inactive} ${INACTIVE_LABEL.toLowerCase()}. Disable anyone who
            should no longer have access on <a href="/admin/users">Users</a> first.
          </p>
          ${markForm()}`,
      )}
      <p>${zoneNote()}</p>
      ${listCard(list)}`,
  );
}

/** The same list as a CSV, with stored timestamps. */
export function accessReviewCsv(db: DatabaseSync, now: string): Array<Array<string | number>> {
  const header = [
    'Name',
    'Email',
    'Role',
    'Team',
    'Status',
    'Sees into walled teams',
    'Last sign-in',
    'Created',
    INACTIVE_LABEL,
  ];
  const rows = accessReviewPeople(db, now).map((person) => [
    person.name,
    person.email,
    person.role,
    person.team,
    person.status,
    person.walls.join('; '),
    person.lastSignInAt ?? 'Never',
    person.createdAt,
    person.inactive ? 'Yes' : 'No',
  ]);
  return [header, ...rows];
}

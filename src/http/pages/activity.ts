import { notifyCard } from './activity-notify.ts';
import { activityTitle } from '../../domain/activity-title.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, requireVisible, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { onOwnCalendar } from '../../commands/after-meeting-target.ts';
import { MANAGERS, WRITERS } from '../../commands/shared.ts';
import { configuredDateOf, configuredToday } from '../../dates.ts';
import { utcToLocalInput } from '../../domain/time-zone.ts';
import { labelOf, CALL_OUTCOMES } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pill, words } from './layout-widgets.ts';
import {
  addDetails,
  recordColumns,
  recordHeader,
  recordTitle,
  summaryList,
} from './record-layout.ts';
import { activityParent, followUpLink } from './activity-follow-up.ts';
import { activityFields } from './timeline-forms.ts';
import { callTypeLabel } from '../../domain/call-types.ts';
import { activityPath, whenText } from './timeline.ts';
import { linkedRecords } from './timeline-links.ts';
import { IMPORTED_FROM, authorLabel } from './timeline-source.ts';
import { redactForm } from './redact.ts';
import type { TimelineRow } from './timeline.ts';
import type { LinkedRecord } from './timeline-links.ts';
import {
  companyOptions,
  referralSourceOptions,
  contactOptions,
  postForm,
  selectField,
  table,
  textField,
} from './widgets.ts';
import type { Option } from './widgets.ts';

type Calendar = 'mine' | 'admin' | 'other';

type ActivityRow = TimelineRow & { version: number; hidden_by: string | null };

/** The activity, or a 404 when it is another team's. Hidden ones open only for the managers of its team. */
function loadActivity(db: DatabaseSync, id: string, actor: Actor): ActivityRow {
  const sight = sightOf(db, actor);
  const found = requireVisible<{ unit_id: string; hidden_at: string | null }>(
    db,
    sight,
    'activities',
    id,
    'Activity',
  );
  const isManager = (MANAGERS as readonly string[]).includes(actor.role);
  const manages = sight.manages === 'all' || sight.manages.includes(found.unit_id);
  if (found.hidden_at && !(isManager && manages)) {
    throw new AppError(404, 'Activity not found');
  }
  return db
    .prepare(
      `SELECT ${SIGHT_CHECKED} a.*, u.display_name AS author FROM activities a
       LEFT JOIN users u ON u.id = a.created_by WHERE a.id = ?`,
    )
    .get(id) as ActivityRow;
}

function dealOptions(db: DatabaseSync, sight: Sight): Option[] {
  const rows = db
    .prepare(
      `SELECT id, name FROM deals d WHERE ${visibleSql(sight, 'deals', 'd')}
       ORDER BY name COLLATE NOCASE, id`,
    )
    .all() as {
    id: string;
    name: string;
  }[];
  return rows.map((row) => [row.id, row.name] as const);
}

function loanOptions(db: DatabaseSync, sight: Sight): Option[] {
  const rows = db
    .prepare(
      `SELECT id, COALESCE(loan_number, 'Loan ' || substr(id, 1, 8)) AS label FROM loans l
       WHERE ${visibleSql(sight, 'loans', 'l')}`,
    )
    .all() as { id: string; label: string }[];
  return rows.map((row) => [row.id, row.label] as const);
}

function linkRow(row: ActivityRow, link: LinkedRecord, canUnlink: boolean): SafeHtml {
  const unlink = canUnlink
    ? postForm(
        activityPath(row.id, `/links/${encodeURIComponent(link.linkId)}/unlink`),
        'Unlink',
        [],
      )
    : '';
  return html`<tr>
    <td><a href="${link.path}">${link.label}</a></td>
    <td>${words(link.source)}</td>
    <td>${unlink}</td>
  </tr>`;
}

function linksCard(
  db: DatabaseSync,
  sight: Sight,
  row: ActivityRow,
  canWrite: boolean,
  links: LinkedRecord[],
): SafeHtml {
  const rows = links.map((link) => linkRow(row, link, canWrite && links.length > 1));
  const action = activityPath(row.id, '/link');
  const add = canWrite
    ? addDetails({
        id: 'add-link',
        summary: 'Link another record',
        formAction: action,
        body: postForm(action, 'Link', [
          selectField('Company', 'companyId', companyOptions(db), '', 'None'),
          selectField('Contact', 'contactId', contactOptions(db), '', 'None'),
          selectField('Deal', 'dealId', dealOptions(db, sight), '', 'None'),
          selectField('Loan', 'loanId', loanOptions(db, sight), '', 'None'),
          selectField('Referral source', 'referralSourceId', referralSourceOptions(db), '', 'None'),
        ]),
      })
    : '';
  return card(
    'Linked records',
    html`${table(['Record', 'Linked by', ''], rows, 'No links.')} ${add}`,
  );
}

function editForm(row: ActivityRow): SafeHtml {
  const action = activityPath(row.id, '/update');
  const values = {
    ...row,
    occurredAt: utcToLocalInput(row.occurred_at),
    callOutcome: row.call_outcome,
  };
  const fields = activityFields(row.kind, {
    occurredAt: values.occurredAt,
    subject: row.subject,
    body: row.body,
    direction: row.direction,
    callOutcome: row.call_outcome,
    callType: row.call_type ?? null,
    durationMinutes: row.duration_minutes,
  });
  return addDetails({
    id: 'edit',
    summary: 'Edit',
    formAction: action,
    body: postForm(action, 'Save', fields, row.version),
  });
}

function visibilityForms(row: ActivityRow, actor: Actor): SafeHtml {
  const isManager = (MANAGERS as readonly string[]).includes(actor.role);
  if (row.hidden_at) {
    const action = activityPath(row.id, '/unhide');
    const form = isManager ? postForm(action, 'Unhide', [], row.version) : '';
    return html`<p>Hidden ${whenText(row.hidden_at)}: ${row.hidden_reason}</p>
      ${form}`;
  }
  const action = activityPath(row.id, '/hide');
  return addDetails({
    id: 'hide',
    summary: 'Hide from timelines',
    formAction: action,
    body: postForm(
      action,
      'Hide',
      [textField('Reason', 'reason', '', { required: true, max: 500 })],
      row.version,
    ),
  });
}

/** Who made an activity: an Outlook meeting says whose calendar it came from, never "system:mail". */
function sourceItems(row: ActivityRow, calendar: Calendar) {
  if (row.origin !== 'outlook') {
    return [
      { label: 'By', value: authorLabel(row) },
      { label: 'Origin', value: row.origin === 'import' ? IMPORTED_FROM : words(row.origin) },
    ];
  }
  const text = {
    mine: 'From your Outlook calendar',
    admin: 'From an Outlook calendar',
    other: 'Outlook',
  };
  return [{ label: 'Origin', value: text[calendar] }];
}

function summaryCard(row: ActivityRow, calendar: Calendar): SafeHtml {
  const items = [
    { label: 'Kind', value: words(row.kind) },
    { label: 'When', value: whenText(row.occurred_at) },
    ...sourceItems(row, calendar),
  ];
  if (row.direction) {
    items.push({ label: 'Direction', value: words(row.direction) });
  }
  if (row.call_outcome) {
    items.push({ label: 'Outcome', value: labelOf(CALL_OUTCOMES, row.call_outcome) });
  }
  if (row.call_type) {
    items.push({ label: 'Call type', value: callTypeLabel(row.call_type) });
  }
  if (row.duration_minutes !== null) {
    items.push({ label: 'Minutes', value: String(row.duration_minutes) });
  }
  return card(
    'Details',
    html`${summaryList(items)}
      <p class="activity-body">${row.body}</p>`,
  );
}

/** Whose calendar an Outlook meeting is on, and the button that opens After the meeting for it. */
function calendarFacts(db: DatabaseSync, actor: Actor, row: ActivityRow, canWrite: boolean) {
  const own = row.origin === 'outlook' && onOwnCalendar(db, actor, row.id);
  const calendar: Calendar = own ? (actor.role === 'admin' ? 'admin' : 'mine') : 'other';
  const due = configuredDateOf(row.occurred_at) <= configuredToday();
  const open = own && canWrite && due && row.kind === 'meeting' && !row.hidden_at;
  const wrapUp = open
    ? html`<a class="button" href="/meetings/after?activity=${encodeURIComponent(row.id)}"
        >Add notes and follow-up</a
      >`
    : undefined;
  return { calendar, wrapUp };
}

/** One activity: what was logged, where it is linked, and who may edit or hide it. */
export function activityPage(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const row = loadActivity(db, id, actor);
  const canWrite = (WRITERS as readonly string[]).includes(actor.role);
  const isManager = (MANAGERS as readonly string[]).includes(actor.role);
  const canEdit = row.origin === 'manual' && canWrite && (row.created_by === actor.id || isManager);
  const badge = row.hidden_at ? pill('Hidden', 'warn') : pill(words(row.kind));
  const { calendar, wrapUp } = calendarFacts(db, actor, row, canWrite);
  const sight = sightOf(db, actor);
  const links = linkedRecords(db, sight, [row.id]);
  const title = activityTitle(row);
  const followUp = followUpLink(activityPath(row.id), title, links);
  const manage = canWrite
    ? card(
        'Manage',
        html`${canEdit ? editForm(row) : ''} ${visibilityForms(row, actor)}
        ${redactForm(db, actor, 'activity', row.id)}`,
      )
    : '';
  return layout(
    recordTitle('Activity', title),
    html`${recordHeader({
      collection: { label: 'Activities', href: '/activities' },
      parent: activityParent(links),
      title,
      badge,
      actions: wrapUp ? [wrapUp, followUp] : followUp,
    })}
    ${recordColumns(
      [summaryCard(row, calendar), linksCard(db, sight, row, canWrite, links)],
      html`${notifyCard(db, actor, row, canWrite)}${manage}`,
    )}`,
  );
}

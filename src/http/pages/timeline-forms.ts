import { notifyFieldFor } from './notify-picker.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { LinkKey } from '../../commands/activities.ts';
import { utcToLocalInput } from '../../domain/time-zone.ts';
import { CALL_OUTCOMES } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { defaultCallType } from '../../domain/call-types.ts';
import {
  callTypeField,
  requestedLogForm,
  requestedTemplate,
  templatePicker,
} from './call-report-form.ts';
import { followUpBlock, priorFollowUps } from './follow-up-form.ts';
import { addDetails } from './record-layout.ts';
import {
  FieldHtml,
  postForm,
  selectField,
  textAreaField,
  textField,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

export const DIRECTIONS: Option[] = [
  ['outbound', 'Outbound'],
  ['inbound', 'Inbound'],
];

type LogKind = 'call' | 'meeting' | 'note';
const LOG_KINDS: LogKind[] = ['call', 'meeting', 'note'];

/** The fields a call, meeting or note share with the edit form; `values` prefill an edit. */
export function activityFields(
  kind: string,
  values: Record<string, string | number | null> = {},
): SafeHtml[] {
  const fields: SafeHtml[] = [
    textField('When', 'occurredAt', values.occurredAt ?? '', { type: 'datetime-local', max: 25 }),
    textField('Subject', 'subject', values.subject ?? '', { max: 200 }),
  ];
  if (kind === 'call') {
    fields.push(
      selectField('Direction', 'direction', DIRECTIONS, values.direction ?? '', 'Not set'),
      selectField(
        'Outcome',
        'callOutcome',
        vocabOptions(CALL_OUTCOMES),
        values.callOutcome ?? '',
        'Not set',
      ),
    );
  }
  if (kind !== 'note') {
    fields.push(
      callTypeField(values.callType as string | null | undefined),
      textField('Minutes', 'durationMinutes', values.durationMinutes ?? '', {
        type: 'number',
        max: 5,
      }),
    );
  }
  fields.push(textAreaField('Notes', 'body', values.body ?? '', 20000));
  return fields;
}

/** The hidden copy of a log form's prefilled When, so the server can tell it was left alone. */
export const WHEN_SHOWN = 'occurredAtShown';

/**
 * A new log form's When starts at the minute the page opened. This hidden field carries that same
 * minute: when the posted When still equals it, the server stamps the moment the form is saved.
 */
export function whenShownField(shown: string): SafeHtml {
  const draw = (posted?: URLSearchParams) =>
    html`<input
      type="hidden"
      name="${WHEN_SHOWN}"
      value="${posted ? (posted.get(WHEN_SHOWN) ?? '') : shown}"
    />`;
  return new FieldHtml(WHEN_SHOWN, 'When', draw);
}

/** The call outcome the actor records most often; Connected until they have logged one. */
function commonOutcome(db: DatabaseSync, actor: Actor): string {
  const row = db
    .prepare(
      `SELECT call_outcome FROM activities
       WHERE kind = 'call' AND call_outcome IS NOT NULL AND created_by = ?
         AND ${visibleSql(sightOf(db, actor), 'activities', 'activities')}
       GROUP BY call_outcome ORDER BY count(*) DESC, call_outcome LIMIT 1`,
    )
    .get(actor.id) as { call_outcome: string } | undefined;
  return row?.call_outcome ?? 'connected';
}

/** "Spoke with": the deal's people first, then the company's current contacts. */
function spokeWithField(db: DatabaseSync, actor: Actor, dealId: string): SafeHtml {
  const sight = sightOf(db, actor);
  const rows = db
    .prepare(
      `SELECT c.id, c.display_name FROM contacts c
       WHERE c.archived_at IS NULL AND (
         c.id IN (SELECT x.contact_id FROM deal_contacts x JOIN deals d ON d.id = x.deal_id
                  WHERE d.id = ? AND ${visibleSql(sight, 'deals', 'd')})
         OR c.id IN (SELECT m.contact_id FROM company_contacts m JOIN deals d ON d.company_id = m.company_id
                  WHERE d.id = ? AND m.ended_on IS NULL AND ${visibleSql(sight, 'deals', 'd')}))
       ORDER BY c.display_name COLLATE NOCASE, c.id`,
    )
    .all(dealId, dealId) as { id: string; display_name: string }[];
  const options: Option[] = rows.map((row) => [row.id, row.display_name] as const);
  const primary = db
    .prepare(
      `SELECT d.primary_contact_id AS id FROM deals d
       WHERE d.id = ? AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(dealId) as { id: string | null } | undefined;
  const chosen = rows.some((row) => row.id === primary?.id) ? primary!.id : '';
  return selectField('Spoke with', 'contactId', options, chosen, 'No one in particular');
}

type LogContext = {
  db: DatabaseSync;
  actor: Actor;
  key: LinkKey;
  recordId: string;
  notify: SafeHtml;
};

function logForm(kind: LogKind, context: LogContext): SafeHtml {
  const { db, actor, key, recordId } = context;
  const action = `/activities/log/${kind}`;
  const target = html`<input type="hidden" name="${key}" value="${recordId}" />`;
  const id = `log-${kind}`;
  // A template the page was opened with fills the notes of the form it asked for.
  const template = requestedLogForm() === id ? requestedTemplate(db) : undefined;
  const defaults = {
    occurredAt: utcToLocalInput(new Date().toISOString()),
    callOutcome: commonOutcome(db, actor),
    direction: 'outbound',
    callType: template?.call_type ?? defaultCallType(db, sightOf(db, actor), { [key]: recordId }),
    body: template?.body ?? '',
  };
  const isDeal = key === 'dealId';
  const prior = isDeal ? priorFollowUps(db, actor, recordId) : [];
  const spoke = isDeal ? [spokeWithField(db, actor, recordId)] : [];
  const picker = kind === 'note' ? html`` : templatePicker(db, id);
  return addDetails({
    id,
    summary: `Log a ${kind}`,
    formAction: action,
    requested: template !== undefined,
    body: html`${picker}${postForm(action, `Log ${kind}`, [
      target,
      ...spoke,
      ...activityFields(kind, defaults),
      whenShownField(defaults.occurredAt),
      followUpBlock(prior),
      context.notify,
    ])}`,
  });
}

/**
 * Records whose action bar already holds Log a call and After the meeting. Their timeline keeps the
 * call form for the bar to open but shows no second button for either.
 */
const BAR_LED: readonly string[] = ['companyId', 'dealId'];

/** The three log forms at the top of a record's timeline, posting with the record prefilled. */
export function logForms(db: DatabaseSync, actor: Actor, key: LinkKey, recordId: string) {
  const context = { db, actor, key, recordId, notify: notifyFieldFor(db, actor, key, recordId) };
  const led = BAR_LED.includes(key as string);
  return html`<div class="${led ? 'timeline-log bar-led' : 'timeline-log'}">
    ${LOG_KINDS.map((kind) => logForm(kind, context))}
  </div>`;
}

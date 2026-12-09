import type { LinkKey } from '../../commands/activities.ts';
import { CALL_OUTCOMES } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { addDetails } from './record-layout.ts';
import { postForm, selectField, textAreaField, textField, vocabOptions } from './widgets.ts';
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
      textField('Minutes', 'durationMinutes', values.durationMinutes ?? '', {
        type: 'number',
        max: 5,
      }),
    );
  }
  fields.push(textAreaField('Notes', 'body', values.body ?? '', 20000));
  return fields;
}

function logForm(kind: LogKind, key: LinkKey, recordId: string): SafeHtml {
  const action = `/activities/log/${kind}`;
  const target = html`<input type="hidden" name="${key}" value="${recordId}" />`;
  return addDetails({
    id: `log-${kind}`,
    summary: `Log a ${kind}`,
    formAction: action,
    body: postForm(action, `Log ${kind}`, [target, ...activityFields(kind)]),
  });
}

/** The three log forms at the top of a record's timeline, posting with the record prefilled. */
export function logForms(key: LinkKey, recordId: string): SafeHtml {
  return html`<div class="timeline-log">
    ${LOG_KINDS.map((kind) => logForm(kind, key, recordId))}
  </div>`;
}

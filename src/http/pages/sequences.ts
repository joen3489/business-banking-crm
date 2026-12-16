import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { isManager } from '../../commands/sequences.ts';
import type { SequenceRow } from '../../commands/sequences.ts';
import { notReadyReason, stepsWithTemplates } from '../../sequences/plan.ts';
import type { SequenceStepTemplate } from '../../sequences/plan.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader, pill } from './layout-widgets.ts';
import { enrollmentTable } from './sequence-enrollments.ts';
import { enrollmentsOfSequence, visibleSequences } from './sequence-data.ts';
import { previewCard } from './sequence-preview.ts';
import { addDetails, breadcrumb, recordTitle } from './record-layout.ts';
import { checkboxField, postForm, selectField, table, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

export type SequenceScope = 'shared' | 'personal';

export const sequencePath = (id: string, suffix = ''): string =>
  `/sequences/${encodeURIComponent(id)}${suffix}`;
export const sequenceBase = (scope: SequenceScope): string =>
  scope === 'shared' ? '/admin/sequences' : '/sequences';

function settingsFields(row: SequenceRow | null): SafeHtml[] {
  return [
    textField('Name', 'name', row?.name ?? '', { required: true, max: 120 }),
    textField('Daily limit (all your sequences)', 'dailyLimit', row?.daily_limit ?? 50, {
      required: true,
      max: 3,
    }),
    textField('Send window opens', 'windowStart', row?.send_window_start ?? '08:00', {
      type: 'time',
      required: true,
      max: 5,
    }),
    textField('Send window closes', 'windowEnd', row?.send_window_end ?? '17:00', {
      type: 'time',
      required: true,
      max: 5,
    }),
    checkboxField(
      'Monday to Friday only',
      'businessDaysOnly',
      row ? row.business_days_only === 1 : true,
    ),
  ];
}

function summaryCard(db: DatabaseSync, row: SequenceRow): SafeHtml {
  const archived = row.archived_at ? pill('Archived', 'warn') : '';
  const problem = notReadyReason(db, row.id);
  const steps = db
    .prepare(`SELECT ${SIGHT_CHECKED} count(*) AS n FROM sequence_steps WHERE sequence_id = ?`)
    .get(row.id) as { n: number };
  return html`<tr>
    <td><a href="${sequencePath(row.id)}">${row.name}</a> ${archived}</td>
    <td>${steps.n}</td>
    <td>${problem ?? 'Ready'}</td>
  </tr>`;
}

/** The sequences of one scope, with an add form: shared (Settings) or the banker's own. */
function holidaysLink(actor: Actor): SafeHtml | string {
  return actor.role === 'admin'
    ? card('Business days', html`<p><a href="/admin/holidays">Holidays sequences skip</a></p>`)
    : '';
}

/** Managers manage the shared sequences in Settings; everyone else reads them here. */
function sharedCard(db: DatabaseSync, actor: Actor): SafeHtml {
  if (isManager(actor)) {
    return card(
      'Shared sequences',
      html`<p><a href="/admin/sequences">Open the shared sequences</a></p>`,
    );
  }
  const rows = visibleSequences(db, actor, 'shared')
    .filter((row) => !row.archived_at)
    .map((row) => {
      const maker = db
        .prepare(
          `SELECT ${SIGHT_CHECKED} u.display_name FROM sequences s JOIN users u ON u.id = s.created_by WHERE s.id = ?`,
        )
        .get(row.id) as { display_name: string } | undefined;
      const steps = db
        .prepare(`SELECT ${SIGHT_CHECKED} count(*) AS n FROM sequence_steps WHERE sequence_id = ?`)
        .get(row.id) as { n: number };
      return html`<tr>
        <td><a href="${sequencePath(row.id)}">${row.name}</a></td>
        <td>${steps.n}</td>
        <td>${maker?.display_name ?? 'The system'}</td>
      </tr>`;
    });
  const body = table(['Sequence', 'Steps', 'Made by'], rows, 'No shared sequences yet.');
  return card(
    'Shared sequences',
    html`<p class="muted">Managers keep these up to date.</p>
      ${body}`,
  );
}

export function sequencesPage(
  db: DatabaseSync,
  actor: Actor,
  scope: SequenceScope,
  writable: boolean,
): SafeHtml {
  const title = scope === 'shared' ? 'Sequences' : 'My sequences';
  const subtitle =
    scope === 'shared'
      ? 'Shared with every banker, who enroll their own contacts and send from their own mailbox. Admins and managers manage them.'
      : 'Only you see these. Shared sequences are listed under Settings, Sequences.';
  const rows = visibleSequences(db, actor, scope).map((row) => summaryCard(db, row));
  const body = table(['Sequence', 'Steps', 'Status'], rows, 'No sequences yet.');
  const base = sequenceBase(scope);
  const add = writable
    ? card('Add a sequence', postForm(base, 'Add sequence', settingsFields(null)))
    : '';
  const shared = scope === 'personal' ? sharedCard(db, actor) : holidaysLink(actor);
  return layout(
    title,
    html`${pageHeader(title, subtitle)}
    ${rows.length > 0 ? listCard(body) : card(title, html`<p>No sequences yet.</p>`)}
    ${add}${shared}`,
  );
}

type Editing = { row: SequenceRow; canEdit: boolean };

function stepOptions(db: DatabaseSync, row: SequenceRow, actor: Actor): Option[] {
  const sql = `SELECT id, name, scope FROM email_templates
    WHERE archived_at IS NULL AND (scope = 'shared' OR (? = 'personal' AND owner_user_id = ?))
    ORDER BY scope DESC, name COLLATE NOCASE`;
  const rows = db.prepare(sql).all(row.scope, actor.id) as { id: string; name: string }[];
  return rows.map((template) => [template.id, template.name] as const);
}

function stepFields(options: Option[], step: SequenceStepTemplate | null): SafeHtml[] {
  return [
    selectField('Email template', 'templateId', options, step?.template_id ?? ''),
    textField(
      'Business days after the step before',
      'delayBusinessDays',
      step?.delay_business_days ?? 1,
      {
        required: true,
        max: 2,
      },
    ),
    checkboxField(
      'Do not send if they replied',
      'stopOnReply',
      step ? step.stop_on_reply === 1 : true,
    ),
  ];
}

function stepRow(step: SequenceStepTemplate, editing: Editing, options: Option[]): SafeHtml {
  const base = sequencePath(editing.row.id, `/steps/${encodeURIComponent(step.id)}`);
  const controls = editing.canEdit
    ? html`${postForm(`${base}/move`, 'Move up', [html`<input type="hidden" name="direction" value="up" />`], step.version, { small: true })}
      ${postForm(`${base}/move`, 'Move down', [html`<input type="hidden" name="direction" value="down" />`], step.version, { small: true })}
      ${addDetails({ id: `edit-${step.id}`, summary: 'Edit', formAction: `${base}/update`, body: postForm(`${base}/update`, 'Save step', stepFields(options, step), step.version) })}
      ${postForm(`${base}/remove`, 'Remove', [], step.version)}`
    : '';
  const delay =
    step.position === 1 && step.delay_business_days === 0
      ? 'Right away'
      : `+${step.delay_business_days} business days`;
  return html`<tr>
    <td>${step.position}</td>
    <td>
      ${step.template.name}
      <div class="sub">${step.template.subject}</div>
    </td>
    <td>${delay}</td>
    <td>${step.stop_on_reply === 1 ? 'Yes' : 'No'}</td>
    <td>${controls}</td>
  </tr>`;
}

function stepsCard(db: DatabaseSync, actor: Actor, editing: Editing): SafeHtml {
  const options = stepOptions(db, editing.row, actor);
  const steps = stepsWithTemplates(db, editing.row.id);
  const rows = steps.map((step) => stepRow(step, editing, options));
  const stepTable = table(['#', 'Template', 'When', 'Stops on reply', ''], rows, 'No steps yet.');
  const add = editing.canEdit
    ? addDetails({
        id: 'add-step',
        summary: 'Add a step',
        formAction: sequencePath(editing.row.id, '/steps'),
        body: postForm(
          sequencePath(editing.row.id, '/steps'),
          'Add step',
          stepFields(options, null),
        ),
      })
    : '';
  return card('Steps', html`${stepTable}${add}`);
}

const OPEN = "status IN ('active', 'paused')";

/** People in the sequence whom the viewer may see; another team's are not counted. */
function openCount(db: DatabaseSync, actor: Actor, id: string): number {
  const seen = visibleSql(sightOf(db, actor), 'sequence_enrollments', 'sequence_enrollments');
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM sequence_enrollments WHERE ${seen} AND sequence_id = ? AND ${OPEN}`,
    )
    .get(id) as { n: number };
  return row.n;
}

/** Whether anyone at all is in the sequence: the steps stay locked for people the viewer cannot see. */
function anyoneOpen(db: DatabaseSync, id: string): boolean {
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} 1 FROM sequence_enrollments WHERE sequence_id = ? AND ${OPEN} LIMIT 1`,
    )
    .get(id);
  return row !== undefined;
}

const STATUSES: Option[] = [
  ['active', 'Active'],
  ['paused', 'Paused'],
  ['completed', 'Completed'],
  ['stopped', 'Stopped'],
];

function settingsCard(row: SequenceRow): SafeHtml {
  const base = sequencePath(row.id);
  const toggle = row.archived_at ? 'restore' : 'archive';
  return card(
    'Settings',
    html`${postForm(`${base}/update`, 'Save settings', settingsFields(row), row.version)}
    ${postForm(`${base}/${toggle}`, row.archived_at ? 'Restore' : 'Archive', [], row.version)}`,
  );
}

function enrollmentsCard(db: DatabaseSync, actor: Actor, id: string, status: string): SafeHtml {
  const filter = html`<form class="filters" method="get">
    ${selectField('Status', 'status', STATUSES, status, 'Any')}<button type="submit">Filter</button>
  </form>`;
  return card(
    'Enrollments',
    html`${filter}${enrollmentTable(enrollmentsOfSequence(db, actor, id, status))}`,
  );
}

type Locked = { open: number; locked: boolean };

function notices(db: DatabaseSync, row: SequenceRow, lock: Locked, writable: boolean): SafeHtml {
  const problem = notReadyReason(db, row.id);
  const notReady = problem
    ? card('Not ready', html`<p>${problem} Nobody can be enrolled until this is fixed.</p>`)
    : '';
  const people = lock.open > 0 ? `${lock.open} people are` : 'people are';
  const note =
    lock.locked && writable
      ? html`<p class="muted">Steps cannot change while ${people} in this sequence.</p>`
      : '';
  return html`${notReady}${note}`;
}

function mayChange(actor: Actor, row: SequenceRow): boolean {
  return (row.scope === 'personal' || isManager(actor)) && actor.role !== 'analyst';
}

function headerFor(row: SequenceRow, sendOn: boolean): SafeHtml {
  const kind = row.scope === 'shared' ? 'Shared' : 'Personal';
  const subtitle = `${kind} sequence. ${sendOn ? '' : 'Sending is not turned on.'}`;
  return pageHeader(
    row.name,
    subtitle,
    undefined,
    row.archived_at ? pill('Archived', 'warn') : undefined,
  );
}

/**
 * Managers go back to the shared list they run; bankers to their own Sequences page, which lists
 * shared ones too. Analysts open no sequence list, so theirs leads to Today.
 */
function sequenceCrumb(actor: Actor, row: SequenceRow): SafeHtml {
  if (actor.role === 'analyst') {
    return breadcrumb('Today', '/', row.name);
  }
  return row.scope === 'shared' && isManager(actor)
    ? breadcrumb('Shared sequences', sequenceBase('shared'), row.name)
    : breadcrumb('Sequences', sequenceBase('personal'), row.name);
}

/** One sequence: settings, steps, a preview for a sample contact and who is enrolled. */
export function sequencePage(
  db: DatabaseSync,
  actor: Actor,
  row: SequenceRow,
  url: URL,
  sendOn: boolean,
): SafeHtml {
  const writable = mayChange(actor, row);
  const lock = { open: openCount(db, actor, row.id), locked: anyoneOpen(db, row.id) };
  const canEdit = writable && !row.archived_at && !lock.locked;
  const sample = url.searchParams.get('sample') ?? '';
  return layout(
    recordTitle('Sequence', row.name),
    html`${sequenceCrumb(actor, row)} ${headerFor(row, sendOn)}
    ${notices(db, row, lock, writable)}${stepsCard(db, actor, { row, canEdit })}
    ${previewCard(db, actor, row.id, sample)}${writable ? settingsCard(row) : ''}
    ${enrollmentsCard(db, actor, row.id, url.searchParams.get('status') ?? '')}`,
  );
}

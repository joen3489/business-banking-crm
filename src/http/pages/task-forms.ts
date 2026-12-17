import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { TASK_TYPES } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { addDetails, breadcrumb, cancelLink } from './record-layout.ts';
import {
  companyOptions,
  contactOptions,
  dateField,
  postForm,
  selectField,
  textAreaField,
  textField,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';
import type { TaskTarget } from './task-data.ts';

const PRIORITIES: Option[] = [
  ['normal', 'Normal'],
  ['high', 'High'],
  ['low', 'Low'],
];

type Values = {
  title?: string;
  type?: string;
  priority?: string;
  dueOn?: string | null;
  notes?: string | null;
};

/** The fields a task's create and edit forms share. */
export function detailFields(values: Values = {}): SafeHtml[] {
  return [
    textField('Title', 'title', values.title ?? '', { required: true, max: 200 }),
    selectField('Type', 'type', vocabOptions(TASK_TYPES), values.type ?? 'follow_up'),
    selectField('Priority', 'priority', PRIORITIES, values.priority ?? 'normal'),
    dateField('Due', 'dueOn', values.dueOn ?? ''),
    textAreaField('Notes', 'notes', values.notes ?? '', 5000),
  ];
}

function rows(db: DatabaseSync, sql: string): Option[] {
  const found = db.prepare(sql).all() as { id: string; label: string }[];
  return found.map((row) => [row.id, row.label] as const);
}

function dealOptions(db: DatabaseSync, sight: Sight): Option[] {
  return rows(
    db,
    `SELECT d.id, d.name || ' (' || c.legal_name || ')' AS label FROM deals d
     JOIN companies c ON c.id = d.company_id WHERE ${visibleSql(sight, 'deals', 'd')}
     ORDER BY d.status <> 'open', d.name COLLATE NOCASE, d.id`,
  );
}

function loanOptions(db: DatabaseSync, sight: Sight): Option[] {
  return rows(
    db,
    `SELECT l.id, COALESCE(l.loan_number, 'Loan ' || substr(l.id, 1, 8)) || coalesce(' (' || c.legal_name || ')', '') AS label
     FROM loans l LEFT JOIN companies c ON c.id = l.borrower_company_id
     WHERE ${visibleSql(sight, 'loans', 'l')} ORDER BY label`,
  );
}

function newTaskFields(db: DatabaseSync, actor: Actor, params: URLSearchParams): SafeHtml[] {
  const link = (name: string) => params.get(name) ?? '';
  const sight = sightOf(db, actor);
  return [
    ...detailFields({ title: link('title'), dueOn: link('dueOn') }),
    selectField('Owner', 'ownerId', userOptions(db), actor.id),
    selectField('Company', 'companyId', companyOptions(db), link('companyId'), 'None'),
    selectField('Contact', 'contactId', contactOptions(db), link('contactId'), 'None'),
    selectField('Deal', 'dealId', dealOptions(db, sight), link('dealId'), 'None'),
    selectField('Loan', 'loanId', loanOptions(db, sight), link('loanId'), 'None'),
    ...originFields(params),
  ];
}

/** The event or key date the form was opened from, kept so the task page can say "From: …". */
function originFields(params: URLSearchParams): SafeHtml[] {
  return (['originEventId', 'originKeyDate'] as const).flatMap((name) => {
    const value = params.get(name);
    return value ? [html`<input type="hidden" name="${name}" value="${value}" />`] : [];
  });
}

/**
 * The new-task page; `?companyId=&contactId=&dealId=&loanId=` preselect the links, `?title=&dueOn=`
 * the wording and date, `?originEventId=` or `?originKeyDate=` where it came from, and `?returnTo=`
 * where Create task and Cancel go back to.
 */
export function newTaskPage(db: DatabaseSync, actor: Actor, params: URLSearchParams): SafeHtml {
  const form = postForm('/tasks', 'Create task', newTaskFields(db, actor, params), undefined, {
    extraButton: cancelLink('/tasks'),
  });
  return layout(
    'New task',
    html`${breadcrumb('Tasks', '/tasks', 'New task')} ${pageHeader('New task')}
    ${card('Task', form)}`,
  );
}

/** A record page's quick-add form: a title and a due date, linked to that record. */
export function quickAddForm(target: TaskTarget, recordId: string, returnTo: string): SafeHtml {
  const hidden = html`<input type="hidden" name="${target}" value="${recordId}" />
    <input type="hidden" name="returnTo" value="${returnTo}" />`;
  return addDetails({
    id: 'add-task',
    summary: 'Add a task',
    formAction: '/tasks',
    body: postForm('/tasks', 'Add task', [
      hidden,
      textField('Title', 'title', '', { required: true, max: 200 }),
      dateField('Due', 'dueOn', ''),
      selectField('Type', 'type', vocabOptions(TASK_TYPES), 'follow_up'),
    ]),
  });
}

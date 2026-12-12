import { localInputToUtc } from '../domain/time-zone.ts';
import { CellError, date, list, text } from './cells.ts';
import type { Parser } from './cells.ts';
import type { Mapping } from './mappings.ts';

const ACTIVITY_TYPES: Record<string, string> = {
  note: 'note',
  call: 'call',
  meeting: 'meeting',
  email: 'email',
  'email summary': 'email',
  'logged email': 'email',
  incoming_email: 'email',
  'incoming email': 'email',
  'sent email': 'email',
};

function words(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** HubSpot's engagement type (`NOTE`, `CALL`, `MEETING`, `EMAIL`) as an activity kind. */
export const activityType: Parser = (value) => {
  const found = ACTIVITY_TYPES[words(value)];
  if (!found) {
    throw new CellError(`"${value}" is not an activity type; use note, call, meeting or email`);
  }
  return found;
};

const CLOCK = /^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})(?::\d{2})?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * When an activity happened. A date alone is noon, so it shows on the right day in any time zone; a time
 * without a zone is the credit union's clock (what the banker saw in HubSpot); a Z or an offset is kept.
 */
export const activityMoment: Parser = (value, warn) => {
  const day = date(value, warn) as string;
  const clock = CLOCK.exec(value.trim());
  if (!clock) {
    return `${day}T12:00:00.000Z`;
  }
  if (!clock[2]) {
    return localInputToUtc(`${day}T${clock[1]}`);
  }
  const instant = new Date(value.trim().replace(' ', 'T'));
  if (Number.isNaN(instant.getTime())) {
    throw new CellError(`"${value}" is not a date and time`);
  }
  return instant.toISOString();
};

const TASK_STATUSES: Record<string, string> = {
  'not started': 'open',
  not_started: 'open',
  open: 'open',
  'in progress': 'open',
  in_progress: 'open',
  waiting: 'open',
  deferred: 'open',
  completed: 'done',
  complete: 'done',
  done: 'done',
};

/** A task's status as the CRM's `open` or `done`; any other word is a row error. */
export const taskStatus: Parser = (value) => {
  const found = TASK_STATUSES[words(value)];
  if (!found) {
    throw new CellError(
      `"${value}" is not a task status; use Not started, In progress or Completed`,
    );
  }
  return found;
};

const required = true;

/** What a history file carries: the key, the type or title, the date, the owner and the records it attaches to. */
export const HISTORY_MAPPINGS: Record<'activities' | 'tasks', Mapping> = {
  activities: {
    system: 'hubspot',
    recordType: 'activity',
    keyHeader: 'Record ID',
    columns: [
      { header: 'Activity type', field: 'kind', parse: activityType, required },
      { header: 'Activity date', field: 'occurredAt', parse: activityMoment, required },
      { header: 'Activity owner email', field: 'ownerEmail', parse: text },
      { header: 'Subject', field: 'subject', parse: text },
      { header: 'Body', field: 'body', parse: text },
      { header: 'Associated company record ID', field: 'companySourceKeys', parse: list },
      { header: 'Associated contact record IDs', field: 'contactSourceKeys', parse: list },
      { header: 'Associated deal record IDs', field: 'dealSourceKeys', parse: list },
    ],
  },
  tasks: {
    system: 'hubspot',
    recordType: 'task',
    keyHeader: 'Record ID',
    columns: [
      { header: 'Title', field: 'title', parse: text, required },
      { header: 'Due date', field: 'dueOn', parse: date },
      { header: 'Status', field: 'status', parse: taskStatus },
      { header: 'Task owner email', field: 'ownerEmail', parse: text },
      { header: 'Notes', field: 'notes', parse: text },
      { header: 'Associated company record ID', field: 'companySourceKeys', parse: list },
      { header: 'Associated contact record IDs', field: 'contactSourceKeys', parse: list },
      { header: 'Associated deal record IDs', field: 'dealSourceKeys', parse: list },
    ],
  },
};

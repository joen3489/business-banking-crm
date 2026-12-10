import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { Vocabulary } from '../../domain/vocab.ts';
import { CONTACT_DAY_CHOICES } from '../../domain/last-contact.ts';
import { labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { pill } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';
import { submittedForm } from '../form-state.ts';
import { CREATE_ANYWAY } from '../../commands/directory.ts';
import {
  checkboxField,
  filterActions,
  postForm,
  selectField,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';
import type { ListFilters } from './directory-data.ts';

export const LIFECYCLES: Vocabulary = [
  ['prospect', 'Prospect'],
  ['member', 'Member'],
  ['former_member', 'Former member'],
];

const TONES: Record<string, Tone> = { member: 'good', prospect: 'warn', former_member: 'warn' };

export function lifecyclePill(lifecycle: string): SafeHtml {
  return pill(labelOf(LIFECYCLES, lifecycle), TONES[lifecycle] ?? 'neutral');
}

export function isManager(actor: Actor): boolean {
  return actor.role === 'admin' || actor.role === 'manager';
}

export function canWrite(actor: Actor): boolean {
  return actor.role !== 'analyst';
}

/** The filters as a query string, for the CSV link beside them. */
export function filterQuery(filters: ListFilters): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value && key !== 'archived') {
      query.set(key, String(value));
    }
  }
  if (filters.archived) {
    query.set('archived', '1');
  }
  return query.toString();
}

/** The GET filter row of a list page: text, owner, optional extras, archived toggle. */
export function filterForm(db: DatabaseSync, filters: ListFilters, extras: SafeHtml[]): SafeHtml {
  const owners: Option[] = [['mine', 'Mine'], ['none', 'Unowned'], ...userOptions(db)];
  return html`<form class="filters" method="get">
    <label
      >Search
      <input type="search" name="q" value="${filters.q}" />
    </label>
    ${selectField('Owner', 'owner', owners, filters.owner, 'Anyone')} ${extras}
    <label
      ><input type="checkbox" name="archived" value="1" ${filters.archived ? 'checked' : ''} /> Show
      archived</label
    >
    ${filterActions()}
  </form>`;
}

export function lifecycleFilter(filters: ListFilters): SafeHtml {
  return selectField('Lifecycle', 'lifecycle', vocabOptions(LIFECYCLES), filters.lifecycle, 'Any');
}

/** Managers pick any owner; a banker can only take an unowned record; an analyst sees nothing. */
export function ownerForm(
  db: DatabaseSync,
  actor: Actor,
  base: string,
  record: { owner_id: string | null; version: number },
): SafeHtml {
  const action = `${base}/owner`;
  if (isManager(actor)) {
    const field = selectField(
      'Owner',
      'ownerId',
      userOptions(db),
      record.owner_id ?? '',
      'Unowned',
    );
    return postForm(action, 'Set owner', [field], record.version);
  }
  if (actor.role === 'banker' && record.owner_id === null) {
    const field = selectField('Owner', 'ownerId', [[actor.id, 'Me']], actor.id);
    return postForm(action, 'Take ownership', [field], record.version);
  }
  return html``;
}

export function archiveForm(
  base: string,
  record: { archived_at: string | null; version: number },
): SafeHtml {
  const archived = record.archived_at !== null;
  const action = `${base}/${archived ? 'restore' : 'archive'}`;
  return postForm(action, archived ? 'Restore' : 'Archive', [], record.version);
}

/** The "Create anyway" box, shown only once a create form was refused as a duplicate. */
export function createAnywayField(action: string): SafeHtml[] {
  const refused = submittedForm(action)?.message.includes(CREATE_ANYWAY);
  return refused ? [checkboxField('Create anyway', 'confirmDuplicate', false)] : [];
}

/** "Not contacted in N days", shared by the contacts and companies lists. */
export function notContactedFilter(filters: ListFilters): SafeHtml {
  const days: Option[] = CONTACT_DAY_CHOICES.map((count) => [String(count), `${count} days`]);
  return selectField('Not contacted in', 'days', days, String(filters.days || ''), 'Any');
}

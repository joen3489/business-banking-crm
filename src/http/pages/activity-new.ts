import { unitOfUser } from '../../auth/scope.ts';
import { notifiablePeople, notifyField } from './notify-picker.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { utcToLocalInput } from '../../domain/time-zone.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { requestedTemplate, templatePicker } from './call-report-form.ts';
import { followUpBlock } from './follow-up-form.ts';
import { breadcrumb, cancelLink } from './record-layout.ts';
import { card, pageHeader } from './layout-widgets.ts';
import type { PickerOptions } from './picker.ts';
import { activityFields, whenShownField } from './timeline-forms.ts';
import { companyOptions, contactOptions, postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';

const KINDS = [
  ['call', 'Call'],
  ['meeting', 'Meeting'],
  ['note', 'Note'],
] as const;

type Kind = (typeof KINDS)[number][0];

function kindOf(url: URL): Kind {
  const asked = url.searchParams.get('kind');
  return KINDS.find(([kind]) => kind === asked)?.[0] ?? 'call';
}

/** The ids of the records this banker owns, so their own come first in a picker. */
function ownedIds(db: DatabaseSync, table: 'contacts' | 'companies', actor: Actor): Set<string> {
  const rows = db
    .prepare(`SELECT id FROM ${table} WHERE owner_id = ? AND archived_at IS NULL`)
    .all(actor.id) as { id: string }[];
  return new Set(rows.map((row) => row.id));
}

/** The picker's choices with the viewer's own records first, in the same order otherwise. */
function ownFirst(options: Option[], owned: Set<string>): Option[] {
  const mine = options.filter(([id]) => owned.has(id));
  return [...mine, ...options.filter(([id]) => !owned.has(id))];
}

function withOwnFirst(options: PickerOptions, owned: Set<string>): PickerOptions {
  const picker = options.picker;
  if (!picker) {
    return options;
  }
  const matches = (term: string) => ownFirst(picker.matches(term), owned);
  return Object.assign(ownFirst(options, owned), { picker: { ...picker, matches } });
}

function kindLinks(current: Kind): SafeHtml {
  const links = KINDS.map(([kind, label]) =>
    kind === current
      ? html`<strong aria-current="page">${label}</strong>`
      : html`<a href="/activities/new?kind=${kind}">${label}</a>`,
  );
  return html`<p class="kind-links">What kind: ${links}</p>`;
}

/**
 * "Log a call or note" from the New menu: pick who it was with, then the same fields and follow-up
 * choices as the deal log form. It posts to the one log command and lands on the record.
 */
export function newLogPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const kind = kindOf(url);
  const action = `/activities/log/${kind}`;
  const contacts = withOwnFirst(contactOptions(db), ownedIds(db, 'contacts', actor));
  const companies = withOwnFirst(companyOptions(db), ownedIds(db, 'companies', actor));
  const when = utcToLocalInput(new Date().toISOString());
  const template = kind === 'note' ? undefined : requestedTemplate(db);
  const fields = [
    selectField('Who with', 'contactId', contacts, '', 'Choose a company instead'),
    selectField('Company (if not a person)', 'companyId', companies, '', 'No company'),
    ...activityFields(kind, {
      occurredAt: when,
      direction: 'outbound',
      callType: template?.call_type ?? null,
      body: template?.body ?? '',
    }),
    whenShownField(when),
    followUpBlock([]),
    notifyField(notifiablePeople(db, actor, unitOfUser(db, actor.id))),
  ];
  const picker = kind === 'note' ? html`` : templatePicker(db, null);
  const form = postForm(action, `Log ${kind}`, fields, undefined, {
    extraButton: cancelLink('/activities'),
  });
  return layout(
    'Log a call or note',
    html`${breadcrumb('Activities', '/activities', 'Log a call or note')}
    ${pageHeader('Log a call or note')}
    ${card('What happened', html`${kindLinks(kind)}${picker}${form}`)}`,
  );
}

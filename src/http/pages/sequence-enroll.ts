import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { apolloGuardSentence, notReadyReason, planEnrollment } from '../../sequences/plan.ts';
import type { PlanEntry } from '../../sequences/plan.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { usableSequences } from './sequence-data.ts';
import { sequencePath } from './sequences.ts';
import { formParts, postForm, selectField, table } from './widgets.ts';

export const PREVIEW_ACTION = '/sequences/enroll/preview';
export const ENROLL_ACTION = '/sequences/enroll';

export const hiddenInput = (name: string, value: string): SafeHtml =>
  html`<input type="hidden" name="${name}" value="${value}" />`;

/** Sequence picker and "Preview enrollment" for a record page; the hidden fields name who. */
export function enrollForm(db: DatabaseSync, actor: Actor, hidden: SafeHtml[]): SafeHtml {
  const options = usableSequences(db, actor);
  if (options.length === 0) {
    return html`<p class="sub">No sequence is ready. <a href="/sequences">Open sequences</a>.</p>`;
  }
  const field = selectField('Sequence', 'sequenceId', options, '', 'Choose a sequence');
  return postForm(PREVIEW_ACTION, 'Preview enrollment', [field, ...hidden]);
}

/** Controls for a bulk bar that already has checkboxes: a sequence and a button posting to the preview. */
export function bulkEnrollControls(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  const options = usableSequences(db, actor);
  if (options.length === 0) {
    return '';
  }
  const field = selectField(
    'Enroll the checked rows in',
    'sequenceId',
    options,
    '',
    'Choose a sequence',
  );
  return html`${field}<button type="submit" formaction="${PREVIEW_ACTION}">
      Preview enrollment
    </button>`;
}

/** The people of a deal as checkboxes, with the sequence picker. */
export function dealEnrollForm(
  db: DatabaseSync,
  actor: Actor,
  dealId: string,
  people: { id: string; name: string }[],
): SafeHtml {
  const options = usableSequences(db, actor);
  if (options.length === 0 || people.length === 0) {
    return html``;
  }
  const field = selectField('Sequence', 'sequenceId', options, '', 'Choose a sequence');
  const parts = formParts(PREVIEW_ACTION, [field]);
  const boxes = people.map(
    (person) =>
      html`<label
        ><input type="checkbox" name="contactId" value="${person.id}" checked />
        ${person.name}</label
      >`,
  );
  return html`<form method="post" action="${PREVIEW_ACTION}">
    ${parts.hidden}${hiddenInput('dealId', dealId)}${boxes}${parts.fields}
    <div class="actions"><button type="submit">Preview enrollment</button></div>
  </form>`;
}

function planRows(plan: PlanEntry[], noContact: PreviewInput['noContact']): SafeHtml[] {
  const skipped = noContact.map(
    (company) =>
      html`<tr>
        <td><a href="${companyPath(company.companyId)}">${company.name}</a></td>
        <td></td>
        <td>${pill('Skipped: no contact', 'warn')}</td>
      </tr>`,
  );
  const rows = plan.map(
    (entry) =>
      html`<tr>
        <td><a href="${contactPath(entry.contactId)}">${entry.name}</a></td>
        <td>${entry.email ?? ''}</td>
        <td>
          ${entry.skip ? pill(`Skipped: ${entry.skip}`, 'warn') : pill('Will be enrolled', 'good')}
        </td>
      </tr>`,
  );
  return [...rows, ...skipped];
}

export type PreviewInput = {
  sequenceId: string;
  sequenceName: string;
  contactIds: string[];
  dealId: string;
  companyId: string;
  /** Company-only prospect entries: they have no contact, so they are skipped. */
  noContact: { companyId: string; name: string }[];
  /** Why this banker cannot send now, or null. */
  senderProblem: string | null;
};

/** Who would be enrolled and who skipped and why, with the confirm button. Nothing is written. */
export function enrollPreviewPage(db: DatabaseSync, actor: Actor, input: PreviewInput): SafeHtml {
  const plan = planEnrollment(db, input.sequenceId, actor, input.contactIds);
  const going = plan.filter((entry) => entry.skip === null).length;
  // Contacts Apollo found who have not been met are left out of the confirm form, which would refuse them.
  const guardedIds = new Set(
    plan
      .filter((entry) => entry.skip === apolloGuardSentence(entry.name))
      .map((entry) => entry.contactId),
  );
  const problem = notReadyReason(db, input.sequenceId) ?? input.senderProblem;
  const hidden = [
    hiddenInput('sequenceId', input.sequenceId),
    hiddenInput('dealId', input.dealId),
    hiddenInput('companyId', input.companyId),
    ...input.contactIds
      .filter((id) => !guardedIds.has(id))
      .map((id) => hiddenInput('contactId', id)),
  ];
  const confirm =
    going > 0 && !problem
      ? postForm(ENROLL_ACTION, `Enroll ${going} ${going === 1 ? 'person' : 'people'}`, hidden)
      : '';
  const summary = problem
    ? html`<p class="field-warning">${problem}</p>`
    : html`<p>
        ${going} will be enrolled and ${plan.length - going + input.noContact.length} skipped. The
        first email goes at the next five-minute run inside your send window, from your own mailbox.
      </p>`;
  return layout(
    'Enroll in a sequence',
    html`${pageHeader('Enroll in a sequence', input.sequenceName)}
      ${card('Preview', html`${summary}${table(['Contact', 'Email', 'Result'], planRows(plan, input.noContact), 'Nobody was chosen.')}${confirm}`)}
      <p><a href="${sequencePath(input.sequenceId)}">Open the sequence</a></p>`,
  );
}

const ENTRY_FORM = 'enroll-entries';

/** The checkbox of a prospect list entry; it belongs to the enroll form, which sits outside the table. */
export function entryPickBox(entryId: string, label: string): SafeHtml {
  return html`<td class="pick">
    <input
      type="checkbox"
      form="${ENTRY_FORM}"
      name="entryId"
      value="${entryId}"
      aria-label="${`Select ${label}`}"
    />
  </td>`;
}

/** Enroll a prospect list's checked entries, or every entry the current filters show. */
export function entryEnrollForm(
  db: DatabaseSync,
  actor: Actor,
  listId: string,
  filters: URLSearchParams,
  shown: number,
): SafeHtml | '' {
  const options = usableSequences(db, actor);
  if (options.length === 0) {
    return '';
  }
  const field = selectField('Sequence', 'sequenceId', options, '', 'Choose a sequence');
  const parts = formParts(PREVIEW_ACTION, [field]);
  const query = new URLSearchParams([...filters].filter(([name]) => name !== 'page'));
  return html`<form id="${ENTRY_FORM}" method="post" action="${PREVIEW_ACTION}" class="bulk-add">
    ${parts.hidden}${hiddenInput('listId', listId)}${hiddenInput('filters', query.toString())}
    <div class="bulk-bar">
      ${parts.fields}
      <button type="submit" name="which" value="selected">Preview checked entries</button>
      <button type="submit" name="which" value="filtered">
        Preview all ${shown} shown by the filters
      </button>
    </div>
  </form>`;
}

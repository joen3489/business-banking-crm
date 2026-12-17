import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { contactPath, referralSourcePath } from '../paths.ts';
import { referralFirmsOf } from './contact-connections.ts';
import { canWrite } from './directory-widgets.ts';
import { card } from './layout-widgets.ts';
import type { RecordPanel } from './panels.ts';
import { contactProspectPanel, prospectAddForm } from './prospect-panel.ts';
import { hiddenInput, enrollForm } from './sequence-enroll.ts';
import { contactSequencePanel } from './sequence-panels.ts';

/** A panel that drew nothing, or only its one-line "nothing yet" row. */
function isQuiet(out: SafeHtml | ''): boolean {
  return out === '' || out.value.includes('card empty-row');
}

function outreachLine(label: string, text: SafeHtml | string, action: SafeHtml | ''): SafeHtml {
  return html`<li>
    <span class="outreach-label">${label}</span> <span>${text}</span>
    ${action ? html`<div class="outreach-action">${action}</div>` : ''}
  </li>`;
}

function firmsText(firms: { id: string; name: string }[]): SafeHtml | string {
  if (firms.length === 0) {
    return 'Not a referral source';
  }
  const links = firms.map(
    (firm) => html`<a href="${referralSourcePath(firm.id)}">${firm.name}</a>`,
  );
  return html`${links.map((link, index) => (index === 0 ? link : html`, ${link}`))}`;
}

/**
 * Sequences, prospect lists and the referral source a person stands for. While the person is in no
 * sequence and on no list, the three read as one card of short lines instead of three thin cards.
 */
export const contactOutreachPanel: RecordPanel = (db, actor, id, extras) => {
  const sequences = contactSequencePanel(db, actor, id, extras);
  const lists = contactProspectPanel(db, actor, id);
  if (!isQuiet(sequences) || !isQuiet(lists)) {
    return html`${sequences}${lists}`;
  }
  const writer = canWrite(actor);
  const enroll =
    writer && extras?.sequencesOn ? enrollForm(db, actor, [hiddenInput('contactId', id)]) : '';
  const add = writer ? prospectAddForm(db, actor, 'contactId', id, contactPath(id)) : '';
  return card(
    'Outreach',
    html`<ul class="outreach-lines">
      ${outreachLine('Sequences', 'Not in a sequence', enroll)}
      ${outreachLine('Prospect lists', 'Not on a prospect list', add)}
      ${outreachLine('Referral source', firmsText(referralFirmsOf(db, id)), '')}
    </ul>`,
  );
};

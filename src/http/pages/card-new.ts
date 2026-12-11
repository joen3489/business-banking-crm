import type { DatabaseSync } from 'node:sqlite';
import { eventChoices } from '../card-data.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb, longDate } from './record-layout.ts';
import { fieldset } from './relationship-new.ts';
import {
  companyOptions,
  dateField,
  postForm,
  selectField,
  textAreaField,
  textField,
} from './widgets.ts';

export const CARD_READ_ACTION = '/cards/read';
export const CARD_SAVE_ACTION = '/cards';

/** A made-up card for the demo's "Try a sample card" link. It names a demo company by its email domain. */
export const SAMPLE_CARD = `Wes Hartigan
Operations Manager
418 Wayne Ave
Dayton, OH 45402
M 937-555-0177
wes.hartigan@brindlecreekbakery.test`;

/** The event picker (recent first) with the inline "new event" fields; shared by both card pages. */
export function eventFields(db: DatabaseSync, today: string, selected = ''): SafeHtml {
  const options = eventChoices(db, today).map(
    (event) => [event.id, `${event.name} (${longDate(event.heldOn)})`] as const,
  );
  return fieldset('Where you met', 'Choose the event, or add a new one.', [
    selectField('Event', 'eventId', [...options], selected, 'No event'),
    textField('New event name', 'newEventName', '', { max: 120 }),
    dateField('New event date', 'newEventDate', today),
  ]);
}

type NewCardOptions = { today: string; companyId: string; sample: boolean; demo: boolean };

function sampleLink(options: NewCardOptions): SafeHtml | '' {
  if (!options.demo) {
    return '';
  }
  return html`<p><a href="/cards/new?sample=1">Try a sample card</a></p>`;
}

/** The first step: paste or type the card's text; the next page shows what was read. */
export function newCardPage(db: DatabaseSync, options: NewCardOptions): SafeHtml {
  const fields = [
    textAreaField('Card text', 'cardText', options.sample ? SAMPLE_CARD : '', 4000, 10),
    html`<p class="muted">
      On an iPhone, hold your camera over the card and tap Live Text, then copy. On Android, use
      Google Lens and copy the text. If the card has a QR code, scan it with the camera and paste
      what it shows.
    </p>`,
    selectField(
      'Company (optional)',
      'companyId',
      companyOptions(db),
      options.companyId,
      'Not sure',
    ),
    eventFields(db, options.today),
  ];
  const form = postForm(CARD_READ_ACTION, 'Read card', fields, undefined, { variant: 'primary' });
  return layout(
    'Scan a business card',
    html`${breadcrumb('Contacts', '/contacts', 'Scan a business card')}
    ${pageHeader('Scan a business card', 'Turn a card into a contact and a follow-up.')}
    ${card('Card', html`${sampleLink(options)}${form}`)}`,
  );
}

/** The line a contact page shows after a card was saved: "Card saved. Follow-up due Dec 15, 2026." */
export function cardSavedNotice(url: URL): SafeHtml | undefined {
  const saved = url.searchParams.get('cardSaved');
  if (saved === null) {
    return undefined;
  }
  const due = /^\d{4}-\d{2}-\d{2}$/.test(saved) ? ` Follow-up due ${longDate(saved)}.` : '';
  return html`<p class="notice" role="status">Card saved.${due}</p>`;
}

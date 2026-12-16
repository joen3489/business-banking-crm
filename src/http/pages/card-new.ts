import type { DatabaseSync } from 'node:sqlite';
import { eventChoices } from '../card-data.ts';
import { cardActionLabel, cardPageTitle } from '../card-wording.ts';
import { html, layout } from '../html.ts';
import { icon } from '../icons.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb, cancelLink, longDate } from './record-layout.ts';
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

type NewCardOptions = {
  today: string;
  companyId: string;
  sample: boolean;
  demo: boolean;
  filesOn: boolean;
  ocrOn: boolean;
  /** A photo already received, kept while the banker pastes the text. */
  photoToken?: string;
  /** The event kept from the card just saved, and the line saying who was saved. */
  eventId?: string;
  savedNotice?: string;
};

/** The photo button leads the form; the CSRF field still comes first, so the photo is checked. */
function photoField(options: NewCardOptions): SafeHtml {
  const waiting = options.photoToken
    ? html`<input type="hidden" name="photoToken" value="${options.photoToken}" />
        <p class="muted">A photo is waiting. Choose another to replace it.</p>`
    : '';
  return html`<div>
    <label class="photo-button"
      >${icon('camera')}<span>${cardActionLabel(options.ocrOn)}</span>
      <input type="file" name="photo" accept="image/*" capture="environment" />
    </label>
    ${waiting}
  </div>`;
}

/** What happens to the photo, at the end of the form. */
function photoNotes(options: NewCardOptions): SafeHtml {
  const keeps = options.filesOn
    ? "The photo is saved to the contact's OneDrive folder when you save the card."
    : 'The photo is not kept because OneDrive files are off.';
  const reads = options.ocrOn ? 'If the card text is empty, the photo is read for it.' : '';
  return html`<p class="muted">${keeps} ${reads}</p>`;
}

function sampleLink(options: NewCardOptions): SafeHtml {
  if (!options.demo) {
    return html``;
  }
  return html`<p class="sample-link"><a href="/cards/new?sample=1">Try a sample card</a></p>`;
}

/** The first step: take a photo or paste the card's text; the next page shows what was read. */
export function newCardPage(db: DatabaseSync, options: NewCardOptions): SafeHtml {
  const fields = [
    photoField(options),
    textAreaField(
      "Or paste the card's text",
      'cardText',
      options.sample ? SAMPLE_CARD : '',
      4000,
      10,
    ),
    html`<p class="muted">
      ${
        options.ocrOn
          ? 'Photo or text: either works. A QR code on the card is read too.'
          : 'Take a photo to keep it, then copy its text with Live Text (iPhone) or Lens (Android) and paste it here.'
      }
    </p>`,
    sampleLink(options),
    selectField(
      'Company (optional)',
      'companyId',
      companyOptions(db),
      options.companyId,
      'Not sure',
    ),
    eventFields(db, options.today, options.eventId ?? ''),
    photoNotes(options),
  ];
  const form = postForm(CARD_READ_ACTION, 'Read card', fields, undefined, {
    variant: 'primary',
    multipart: true,
    extraButton: cancelLink('/contacts'),
  });
  const title = cardPageTitle(options.ocrOn);
  const saved = options.savedNotice
    ? html`<p class="notice" role="status">${options.savedNotice}</p>`
    : '';
  return layout(
    title,
    html`${breadcrumb('Contacts', '/contacts', title)}
    ${pageHeader(title, 'Turn a card into a contact and a follow-up.')} ${saved}
    ${card('Card', form)}`,
  );
}

/** What the contact page says for each reason code; any other value in the address says nothing. */
const PHOTO_FAILURES: Record<string, string> = {
  'failed:name': ' The photo was not kept because its file name looked like an account number.',
  'failed:not-connected': ' The photo was not kept because Outlook is not connected.',
  'failed:refused': ' The photo was not kept because OneDrive refused it.',
};

/** The line a contact page shows after a card was saved: "Card saved. Follow-up due Dec 15, 2026." */
export function cardSavedNotice(url: URL): SafeHtml | undefined {
  const saved = url.searchParams.get('cardSaved');
  if (saved === null) {
    return undefined;
  }
  const due = /^\d{4}-\d{2}-\d{2}$/.test(saved) ? ` Follow-up due ${longDate(saved)}.` : '';
  const photo = url.searchParams.get('cardPhoto') ?? '';
  const kept = photo === 'kept' ? " The photo is in the contact's OneDrive folder." : '';
  const failed = PHOTO_FAILURES[photo] ?? '';
  return html`<p class="notice" role="status">Card saved.${due}${kept}${failed}</p>`;
}

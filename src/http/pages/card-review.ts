import type { DatabaseSync } from 'node:sqlite';
import type { ParsedCard } from '../../domain/card-parse.ts';
import { contactMatches, emailMatchId } from '../card-data.ts';
import type { Match, Probe } from '../card-data.ts';
import { cardPageTitle } from '../card-wording.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { createAnywayField } from './directory-widgets.ts';
import { CARD_SAVE_ACTION, eventFields } from './card-new.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb } from './record-layout.ts';
import { fieldset } from './relationship-new.ts';
import { contactPath } from '../paths.ts';
import { FieldGroup, FieldHtml, checkboxField, companyOptions, dateField } from './widgets.ts';
import { postForm, selectField, textAreaField, textField } from './widgets.ts';

export const MAX_SLOTS = 6;
/** The value of the "Create a new contact" choice; an absent choice never creates a duplicate. */
export const NEW_CONTACT = 'new';

/** What the review form starts with: the parsed card, plus the choices made on the first page. */
export type Start = {
  card: ParsedCard;
  eventId: string;
  newEventName: string;
  newEventDate: string;
  followUpOn: string;
};

/** The review form's values, as the form would post them. */
export function startValues(start: Start): URLSearchParams {
  const { card: read } = start;
  const values = new URLSearchParams({
    firstName: read.firstName,
    lastName: read.lastName,
    title: read.title,
    companyId: read.companyId ?? '',
    companyLegalName: read.companyId ? '' : read.company,
    website: read.website,
    street: read.address.street,
    city: read.address.city,
    state: read.address.state,
    postalCode: read.address.postalCode,
    note: read.note,
    eventId: start.eventId,
    newEventName: start.newEventName,
    newEventDate: start.newEventDate,
    followUp: 'on',
    followUpOn: start.followUpOn,
    followUpTitle: `Follow up with ${[read.firstName, read.lastName].filter(Boolean).join(' ') || 'this contact'}`,
  });
  read.emails.slice(0, MAX_SLOTS).forEach((value, index) => values.set(`email${index}`, value));
  read.phones.slice(0, MAX_SLOTS).forEach((phone, index) => {
    values.set(`phone${index}`, phone.value);
    values.set(`phoneLabel${index}`, phone.label ?? '');
  });
  return values;
}

/** Entries `prefix0`, `prefix1`, ... that hold something. */
export function indexed(values: URLSearchParams, prefix: string): number[] {
  const slots = [...Array(MAX_SLOTS).keys()];
  return slots.filter((index) => (values.get(`${prefix}${index}`) ?? '').trim() !== '');
}

function slotCount(values: URLSearchParams, prefix: string): number {
  return Math.min(MAX_SLOTS, Math.max(2, indexed(values, prefix).length + 1));
}

function slots(count: number): number[] {
  return [...Array(count).keys()];
}

export function probeOf(values: URLSearchParams): Probe {
  const get = (name: string) => (values.get(name) ?? '').trim();
  return {
    emails: indexed(values, 'email').map((index) => get(`email${index}`)),
    phones: indexed(values, 'phone').map((index) => get(`phone${index}`)),
    firstName: get('firstName'),
    lastName: get('lastName'),
    companyId: get('companyId') || null,
  };
}

function matchLabel(match: Match, checked: boolean): SafeHtml {
  const where = match.company ? ` at ${match.company}` : '';
  return html`<label class="choice"
    ><input type="radio" name="contactId" value="${match.id}" ${checked ? 'checked' : ''} /> Add to
    this contact: <a href="${contactPath(match.id)}">${match.name}</a>${where}
    <span class="muted">(${match.reasons.join(', ')})</span></label
  >`;
}

/** "Create a new contact", or add to one of the likely matches. Nothing is merged unless chosen here. */
function matchesField(matches: Match[], initial: string): SafeHtml[] {
  if (matches.length === 0) {
    return [];
  }
  const draw = (posted?: URLSearchParams) => {
    // A posted form without the choice (a match that appeared after the page was drawn) has none.
    const chosen = posted ? (posted.get('contactId') ?? '') : initial;
    const fresh = chosen === NEW_CONTACT ? 'checked' : '';
    return html`<fieldset class="relationship-part">
      <legend>Is this someone already in the CRM?</legend>
      <p class="muted">Nothing is merged unless you choose it.</p>
      ${matches.map((match) => matchLabel(match, chosen === match.id))}
      <label class="choice"
        ><input type="radio" name="contactId" value="new" ${fresh} /> Create a new contact</label
      >
    </fieldset>`;
  };
  return [new FieldHtml('contactId', 'Contact', draw)];
}

const PHONE_TYPES = [
  ['mobile', 'Mobile'],
  ['work', 'Work'],
] as const;

/** The first email and phone, which show at once; `rest` are the other slots and phone types. */
function detailFields(values: URLSearchParams): { first: SafeHtml[]; rest: SafeHtml[] } {
  const emails = slots(slotCount(values, 'email')).map((index) =>
    textField('Email', `email${index}`, values.get(`email${index}`), { max: 200 }),
  );
  const phones = slots(slotCount(values, 'phone')).map((index) => [
    textField('Phone', `phone${index}`, values.get(`phone${index}`), { max: 40 }),
    selectField(
      'Phone type',
      `phoneLabel${index}`,
      [...PHONE_TYPES],
      values.get(`phoneLabel${index}`) ?? '',
      'Not set',
    ),
  ]);
  const [firstPhone = [], ...otherPhones] = phones;
  return {
    first: [emails[0], firstPhone[0]].filter((field) => field !== undefined),
    rest: [...emails.slice(1), ...firstPhone.slice(1), ...otherPhones.flat()],
  };
}

function companyFields(db: DatabaseSync, values: URLSearchParams): SafeHtml {
  const get = (name: string) => values.get(name) ?? '';
  return fieldset('Company', 'Pick the company, or leave it empty and name a new one.', [
    selectField(
      'Existing company',
      'companyId',
      companyOptions(db),
      get('companyId'),
      'A new company',
    ),
    textField('New company name', 'companyLegalName', get('companyLegalName'), { max: 200 }),
    ...createAnywayField(CARD_SAVE_ACTION),
  ]);
}

function addressFields(values: URLSearchParams): SafeHtml {
  const get = (name: string) => values.get(name) ?? '';
  return fieldset('Company website and address', 'Used when the company is new.', [
    textField('Website', 'website', get('website'), { max: 200 }),
    textField('Street', 'street', get('street'), { max: 200 }),
    textField('City', 'city', get('city'), { max: 100 }),
    textField('State', 'state', get('state'), { max: 40 }),
    textField('ZIP', 'postalCode', get('postalCode'), { max: 20 }),
  ]);
}

/** Everything past the first five fields, behind a fold that opens again when a save is refused. */
function moreFold(inputs: SafeHtml[]): SafeHtml {
  return new FieldGroup(
    inputs,
    (inner, failed) =>
      html`<details class="terms-fold card-more" ${failed ? 'open' : ''}>
        <summary>Address, event, note and follow-up</summary>
        ${inner}
      </details>`,
  );
}

/** What the page says about the photo: it waits for the save, or OneDrive files are off. */
function photoNotice(values: URLSearchParams): SafeHtml {
  if (values.get('photoToken')) {
    return html`<input type="hidden" name="photoToken" value="${values.get('photoToken')}" />
      <p class="muted">The photo is saved to this contact's OneDrive folder when you save.</p>`;
  }
  if (values.get('photoNotKept')) {
    return html`<input type="hidden" name="photoNotKept" value="1" />
      <p class="muted">The photo is not kept because OneDrive files are off.</p>`;
  }
  return html``;
}

/** A line when the card text was longer than the reader takes. */
function readNotice(values: URLSearchParams): SafeHtml {
  const notice = values.get('readNotice') ?? '';
  return notice === '' ? html`` : html`<p class="notice" role="status">${notice}</p>`;
}

/** The review page: every field read from the card, editable, with the follow-up on by default. */
export function reviewPage(db: DatabaseSync, today: string, values: URLSearchParams): SafeHtml {
  const get = (name: string) => values.get(name) ?? '';
  const matches = contactMatches(db, probeOf(values));
  const details = detailFields(values);
  const person = fieldset('Person', 'Check what was read from the card.', [
    textField('First name', 'firstName', get('firstName'), { max: 80 }),
    textField('Last name', 'lastName', get('lastName'), { max: 80 }),
    textField('Title', 'title', get('title'), { max: 120 }),
    ...details.first,
  ]);
  const followUp = fieldset('Next step', 'A follow-up task is added to your list.', [
    checkboxField('Add a follow-up task', 'followUp', get('followUp') !== ''),
    dateField('Due', 'followUpOn', get('followUpOn')),
    textField('Task', 'followUpTitle', get('followUpTitle'), { max: 200 }),
  ]);
  const fields = [
    readNotice(values),
    ...matchesField(matches, emailMatchId(matches) || NEW_CONTACT),
    person,
    companyFields(db, values),
    moreFold([
      ...details.rest,
      addressFields(values),
      eventFields(db, today, get('eventId')),
      textAreaField(
        'Note (text the reader did not use is kept here)',
        'note',
        get('note'),
        4000,
        5,
      ),
      followUp,
    ]),
    photoNotice(values),
  ];
  const form = postForm(CARD_SAVE_ACTION, 'Save card', fields, undefined, {
    variant: 'primary',
    extraButton: html`<button type="submit" name="another" value="1">
      Save and scan another
    </button>`,
  });
  return layout(
    'Review the card',
    html`${breadcrumb(cardPageTitle(), '/cards/new', 'Review')}
    ${pageHeader('Review the card', 'Fix anything that was read wrong, then save.')}
    ${card('What was read', form)}`,
  );
}

import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { screenInput } from '../commands/screen.ts';
import { configuredToday } from '../dates.ts';
import { discardPhoto, findPhoto } from '../cards/photo-store.ts';
import type { StoredPhoto } from '../cards/photo-store.ts';
import { ocrEnabled, ocrMessage, readCardPhoto } from '../cards/ocr.ts';
import { filesEnabled } from '../mail/consent.ts';
import { MAX_CARD_CHARS, parseCard } from '../domain/card-parse.ts';
import { AppError } from '../errors.ts';
import { followUpDate, knownCompanies } from './card-data.ts';
import { keepCardPhoto } from './card-photo.ts';
import { withScope } from './form-state.ts';
import type { FormState } from './form-state.ts';
import { page, readForm, redirect } from './forms.ts';
import { emptyReceived, receive } from './card-upload.ts';
import type { Received } from './card-upload.ts';
import { CARD_READ_ACTION, CARD_SAVE_ACTION, newCardPage } from './pages/card-new.ts';
import { NEW_CONTACT, indexed, reviewPage, startValues } from './pages/card-review.ts';
import { contactPath } from './paths.ts';
import { htmlResult } from './router.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';
import type { SafeHtml } from './html.ts';

const text = (form: URLSearchParams, name: string): string | null =>
  (form.get(name) ?? '').trim() || null;

/** A refused form answers with its own page, the person's input kept and the reason in the banner. */
async function failedPage(
  context: RouteContext,
  error: unknown,
  action: string,
  draw: (values: URLSearchParams) => SafeHtml,
  posted?: URLSearchParams,
): Promise<RouteResult> {
  // A form read in full has its fields in hand; a 413 there is the photo or request being too big.
  const answered = posted ? [400, 409, 413] : [400, 409];
  if (!(error instanceof AppError) || !answered.includes(error.status)) {
    throw error;
  }
  const values = posted ?? new URLSearchParams(await context.readBody());
  const state: FormState = {
    formId: action,
    values,
    message: error.message,
    issues: error.issues ?? [],
    stale: false,
    labels: new Map(),
  };
  return htmlResult(
    error.status,
    withScope(action, state, () => draw(values)),
  );
}

const CUT_NOTICE = `Only the first ${MAX_CARD_CHARS.toLocaleString('en-US')} characters of the card text were read.`;

/** The card text, cut at the reader's limit and screened; `cut` says the end was dropped. */
function readText(form: URLSearchParams): { cardText: string; cut: boolean } {
  const full = (form.get('cardText') ?? '').trim();
  if (full === '') {
    throw new AppError(400, "Card text: Paste or type the card's text.");
  }
  const cardText = full.slice(0, MAX_CARD_CHARS);
  screenInput('card.read', { cardText });
  return { cardText, cut: cardText.length < full.length };
}

/** Chooses the photo this request leaves waiting: a new one replaces the one the page carried. */
function currentPhoto(context: RouteContext, received: Received): StoredPhoto | null {
  const carried = findPhoto(context.actor.id, received.form.get('photoToken') ?? '');
  if (received.photo && carried) {
    discardPhoto(carried);
  }
  return received.photo ?? carried;
}

/** "Saved Jane Doe. Next card." after "Save and scan another". */
function savedNotice(query: URLSearchParams): string | undefined {
  const name = (query.get('savedName') ?? '').trim().slice(0, 120);
  if (name === '') {
    return undefined;
  }
  const photo = query.get('cardPhoto') === 'failed' ? ' The photo was not kept.' : '';
  return `Saved ${name}. Next card.${photo}`;
}

function newPageFor(context: RouteContext, values: URLSearchParams): SafeHtml {
  return newCardPage(context.db, {
    today: configuredToday(),
    companyId: values.get('companyId') ?? '',
    sample: false,
    demo: context.auth.mode === 'demo',
    filesOn: filesEnabled(context.auth),
    ocrOn: ocrEnabled(),
    photoToken: values.get('photoToken') ?? undefined,
  });
}

/** With the text box empty, the photo is read for it; a failure asks for pasted text. */
async function textFromPhoto(form: URLSearchParams, photo: StoredPhoto | null): Promise<boolean> {
  if ((form.get('cardText') ?? '').trim() !== '') {
    return false;
  }
  if (!photo) {
    throw new AppError(400, "Card text: Paste or type the card's text.");
  }
  const result = await readCardPhoto(photo.path);
  if (result.status === 'ok') {
    form.set('cardText', result.text);
    return true;
  }
  const reason =
    result.status === 'off' ? 'Reading text from photos is not turned on.' : ocrMessage(result);
  throw new AppError(
    400,
    result.status === 'off' ? `${reason} Paste the card text below.` : (reason ?? ''),
  );
}

type Settled = { photo: StoredPhoto | null; fromPhoto: boolean };

/** Settles what happens to the photo: kept for the save, or dropped with the reason on the page. */
async function settlePhoto(context: RouteContext, received: Received): Promise<Settled> {
  const { form } = received;
  const photo = currentPhoto(context, received);
  const keeping = photo !== null && filesEnabled(context.auth);
  form.set('photoToken', keeping ? photo.token : '');
  let fromPhoto: boolean;
  try {
    fromPhoto = await textFromPhoto(form, photo);
  } finally {
    if (!keeping) {
      discardPhoto(photo);
    }
  }
  if (!keeping && (received.photoNote || photo)) {
    form.set('photoNotKept', '1');
  }
  return { photo: keeping ? photo : null, fromPhoto };
}

const SCREENED_PHOTO =
  'The photo was not kept because it shows an account, routing or Social Security number. Paste the card text below, without it.';

/** The text to read. Text found on the photo that trips the sensitive screen takes the photo with it. */
function screenedText(form: URLSearchParams, settled: Settled) {
  try {
    return readText(form);
  } catch (error) {
    if (settled.fromPhoto && error instanceof AppError) {
      discardPhoto(settled.photo);
      form.set('photoToken', '');
      form.set('cardText', '');
      throw new AppError(400, SCREENED_PHOTO);
    }
    throw error;
  }
}

async function readCard(context: RouteContext): Promise<RouteResult> {
  const { db } = context;
  const today = configuredToday();
  const received = emptyReceived();
  try {
    await receive(context, received);
    const { form } = received;
    const settled = await settlePhoto(context, received);
    const { cardText, cut } = screenedText(form, settled);
    const parsed = parseCard(cardText, knownCompanies(db));
    parsed.companyId = text(form, 'companyId') ?? parsed.companyId;
    const values = startValues({
      card: parsed,
      eventId: text(form, 'eventId') ?? '',
      newEventName: text(form, 'newEventName') ?? '',
      newEventDate: text(form, 'newEventDate') ?? today,
      followUpOn: followUpDate(db, today),
    });
    for (const name of ['photoToken', 'photoNotKept']) {
      values.set(name, form.get(name) ?? '');
    }
    values.set('readNotice', cut ? CUT_NOTICE : '');
    return page(reviewPage(db, today, values));
  } catch (error) {
    return failedPage(
      context,
      error,
      CARD_READ_ACTION,
      (values) => newPageFor(context, values),
      received.form,
    );
  }
}

function newCompanyInput(form: URLSearchParams): Record<string, unknown> | null {
  const legalName = text(form, 'companyLegalName');
  if (!legalName || text(form, 'companyId')) {
    return null;
  }
  return {
    legalName,
    website: text(form, 'website'),
    street: text(form, 'street'),
    city: text(form, 'city'),
    state: text(form, 'state'),
    postalCode: text(form, 'postalCode'),
    confirmDuplicate: form.has('confirmDuplicate'),
  };
}

function newEventInput(form: URLSearchParams, today: string): Record<string, unknown> | null {
  const name = text(form, 'newEventName');
  return name ? { name, heldOn: text(form, 'newEventDate') ?? today, location: null } : null;
}

function saveInput(db: DatabaseSync, form: URLSearchParams, today: string) {
  const choice = text(form, 'contactId');
  const createNew = choice === NEW_CONTACT;
  const wantsFollowUp = form.has('followUp');
  return {
    contactId: createNew ? null : choice,
    firstName: text(form, 'firstName'),
    lastName: text(form, 'lastName'),
    title: text(form, 'title'),
    emails: indexed(form, 'email').map((index) => text(form, `email${index}`)),
    phones: indexed(form, 'phone').map((index) => ({
      value: text(form, `phone${index}`),
      label: text(form, `phoneLabel${index}`),
    })),
    companyId: text(form, 'companyId'),
    company: newCompanyInput(form),
    eventId: text(form, 'eventId'),
    newEvent: newEventInput(form, today),
    note: text(form, 'note'),
    followUpOn: wantsFollowUp ? (text(form, 'followUpOn') ?? followUpDate(db, today)) : null,
    followUpTitle: text(form, 'followUpTitle'),
    // A second contact with a held email is made only when the banker said so on the page.
    confirmDuplicate: form.has('confirmDuplicate') || createNew,
  };
}

type Saved = { contactId: string; eventId: string | null };

/** The empty card form again, with the event kept and "Saved Jane Doe. Next card." above it. */
function scanAnotherPath(
  input: { firstName: string | null; lastName: string | null },
  saved: Saved,
  photo: string | null,
): string {
  const name = [input.firstName, input.lastName].filter(Boolean).join(' ') || 'the card';
  const query = new URLSearchParams({ savedName: name.slice(0, 120) });
  if (saved.eventId) {
    query.set('eventId', saved.eventId);
  }
  if (photo?.startsWith('failed')) {
    query.set('cardPhoto', 'failed');
  }
  return `/cards/new?${query.toString()}`;
}

async function saveCard(context: RouteContext): Promise<RouteResult> {
  const { db, actor } = context;
  const today = configuredToday();
  try {
    const form = await readForm(context);
    const input = saveInput(db, form, today);
    const result = runCommand(db, actor, {
      command: 'card.save',
      idempotencyKey: form.get('idempotencyKey') ?? '',
      input,
    }) as Saved;
    const query = new URLSearchParams({ cardSaved: input.followUpOn ?? 'none' });
    const photo = findPhoto(actor.id, form.get('photoToken') ?? '');
    if (photo) {
      try {
        query.set('cardPhoto', await keepCardPhoto(context, photo, result.contactId, today));
      } finally {
        discardPhoto(photo);
      }
    }
    if (form.get('another') === '1') {
      return redirect(scanAnotherPath(input, result, query.get('cardPhoto')));
    }
    return redirect(`${contactPath(result.contactId)}?${query.toString()}`);
  } catch (error) {
    return failedPage(context, error, CARD_SAVE_ACTION, (values) => reviewPage(db, today, values));
  }
}

export const cardRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/cards/new',
    access: 'writer',
    handler: (context) => {
      const query = context.url.searchParams;
      return page(
        newCardPage(context.db, {
          today: configuredToday(),
          companyId: query.get('companyId') ?? '',
          sample: query.get('sample') === '1' && context.auth.mode === 'demo',
          demo: context.auth.mode === 'demo',
          filesOn: filesEnabled(context.auth),
          ocrOn: ocrEnabled(),
          eventId: query.get('eventId') ?? '',
          savedNotice: savedNotice(query),
        }),
      );
    },
  },
  { method: 'POST', pattern: CARD_READ_ACTION, access: 'writer', raw: true, handler: readCard },
  { method: 'POST', pattern: CARD_SAVE_ACTION, access: 'writer', handler: saveCard },
];

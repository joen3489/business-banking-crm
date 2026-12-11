import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { screenInput } from '../commands/screen.ts';
import { configuredToday } from '../dates.ts';
import { discardPhoto, findPhoto, storePhoto } from '../cards/photo-store.ts';
import type { StoredPhoto } from '../cards/photo-store.ts';
import { ocrEnabled, ocrMessage, readCardPhoto } from '../cards/ocr.ts';
import { filesEnabled } from '../mail/consent.ts';
import { parseCard } from '../domain/card-parse.ts';
import { AppError } from '../errors.ts';
import { contactMatches, emailMatchId, followUpDate, knownCompanies } from './card-data.ts';
import { keepCardPhoto } from './card-photo.ts';
import { withScope } from './form-state.ts';
import type { FormState } from './form-state.ts';
import { page, readForm, redirect } from './forms.ts';
import { MultipartReader, boundaryOf } from './multipart.ts';
import { resolvePickers } from './pages/picker.ts';
import { CARD_READ_ACTION, CARD_SAVE_ACTION, newCardPage } from './pages/card-new.ts';
import { indexed, probeOf, reviewPage, startValues } from './pages/card-review.ts';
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
  if (!(error instanceof AppError) || (error.status !== 400 && error.status !== 409)) {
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

function readText(form: URLSearchParams): string {
  const cardText = (form.get('cardText') ?? '').trim();
  if (cardText === '') {
    throw new AppError(400, "Card text: Paste or type the card's text.");
  }
  screenInput('card.read', { cardText });
  return cardText;
}

const CARD_TEXT_BYTES = 16 * 1024;

type Received = { form: URLSearchParams; photo: StoredPhoto | null; photoNote: string | null };

/** Reads the card form. The CSRF field is checked before any file is written. */
async function receive(context: RouteContext): Promise<Received> {
  const boundary = boundaryOf(context.req.headers['content-type']);
  const form = new URLSearchParams();
  let photo: StoredPhoto | null = null;
  let photoNote: string | null = null;
  if (!boundary) {
    const body = new URLSearchParams(await context.readBody());
    context.verifyCsrf(body.get('_csrf'));
    resolvePickers(context.db, body);
    return { form: body, photo, photoNote };
  }
  const reader = new MultipartReader(context.req, boundary);
  let checked = false;
  for (let part = await reader.next(); part; part = await reader.next()) {
    if (part.fileName === null) {
      const value = await reader.text(part, CARD_TEXT_BYTES);
      form.append(part.name, value);
      if (part.name === '_csrf') {
        context.verifyCsrf(value);
        checked = true;
      }
      continue;
    }
    if (!checked) {
      throw new AppError(403, 'Invalid CSRF token');
    }
    if (part.name !== 'photo') {
      continue;
    }
    if (!filesEnabled(context.auth) && !ocrEnabled()) {
      for await (const chunk of part.body) {
        void chunk;
      }
      photoNote = 'off';
      continue;
    }
    photo = await storePhoto(context.actor.id, part.body);
  }
  resolvePickers(context.db, form);
  return { form, photo, photoNote };
}

/** Chooses the photo this request leaves waiting: a new one replaces the one the page carried. */
function currentPhoto(context: RouteContext, received: Received): StoredPhoto | null {
  const carried = findPhoto(context.actor.id, received.form.get('photoToken') ?? '');
  if (received.photo && carried) {
    discardPhoto(carried);
  }
  return received.photo ?? carried;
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
async function textFromPhoto(form: URLSearchParams, photo: StoredPhoto | null): Promise<void> {
  if ((form.get('cardText') ?? '').trim() !== '') {
    return;
  }
  if (!photo) {
    throw new AppError(400, "Card text: Paste or type the card's text.");
  }
  const result = await readCardPhoto(photo.path);
  if (result.status === 'ok') {
    form.set('cardText', result.text);
    return;
  }
  const reason =
    result.status === 'off' ? 'Reading text from photos is not turned on.' : ocrMessage(result);
  throw new AppError(
    400,
    result.status === 'off' ? `${reason} Paste the card text below.` : (reason ?? ''),
  );
}

/** Settles what happens to the photo: kept for the save, or dropped with the reason on the page. */
async function settlePhoto(context: RouteContext, received: Received): Promise<void> {
  const { form } = received;
  const photo = currentPhoto(context, received);
  const keeping = photo !== null && filesEnabled(context.auth);
  form.set('photoToken', keeping ? photo.token : '');
  try {
    await textFromPhoto(form, photo);
  } finally {
    if (!keeping) {
      discardPhoto(photo);
    }
  }
  if (!keeping && (received.photoNote || photo)) {
    form.set('photoNotKept', '1');
  }
}

async function readCard(context: RouteContext): Promise<RouteResult> {
  const { db } = context;
  const today = configuredToday();
  let received: Received | null = null;
  try {
    received = await receive(context);
    const { form } = received;
    await settlePhoto(context, received);
    const parsed = parseCard(readText(form), knownCompanies(db));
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
    return page(reviewPage(db, today, values));
  } catch (error) {
    return failedPage(
      context,
      error,
      CARD_READ_ACTION,
      (values) => newPageFor(context, values),
      received?.form,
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
  const contactId = text(form, 'contactId');
  const exactEmail = emailMatchId(contactMatches(db, probeOf(form))) !== '';
  const wantsFollowUp = form.has('followUp');
  return {
    contactId,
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
    confirmDuplicate: form.has('confirmDuplicate') || (contactId === null && exactEmail),
  };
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
    }) as { contactId: string };
    const query = new URLSearchParams({ cardSaved: input.followUpOn ?? 'none' });
    const photo = findPhoto(actor.id, form.get('photoToken') ?? '');
    if (photo) {
      try {
        query.set('cardPhoto', await keepCardPhoto(context, photo, result.contactId, today));
      } finally {
        discardPhoto(photo);
      }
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
        }),
      );
    },
  },
  { method: 'POST', pattern: CARD_READ_ACTION, access: 'writer', raw: true, handler: readCard },
  { method: 'POST', pattern: CARD_SAVE_ACTION, access: 'writer', handler: saveCard },
];

import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { screenInput } from '../commands/screen.ts';
import { configuredToday } from '../dates.ts';
import { parseCard } from '../domain/card-parse.ts';
import { AppError } from '../errors.ts';
import { contactMatches, emailMatchId, followUpDate, knownCompanies } from './card-data.ts';
import { withScope } from './form-state.ts';
import type { FormState } from './form-state.ts';
import { page, readForm, redirect } from './forms.ts';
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
): Promise<RouteResult> {
  if (!(error instanceof AppError) || (error.status !== 400 && error.status !== 409)) {
    throw error;
  }
  const values = new URLSearchParams(await context.readBody());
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

async function readCard(context: RouteContext): Promise<RouteResult> {
  const { db } = context;
  const today = configuredToday();
  try {
    const form = await readForm(context);
    const parsed = parseCard(readText(form), knownCompanies(db));
    const chosen = text(form, 'companyId');
    parsed.companyId = chosen ?? parsed.companyId;
    const start = {
      card: parsed,
      eventId: text(form, 'eventId') ?? '',
      newEventName: text(form, 'newEventName') ?? '',
      newEventDate: text(form, 'newEventDate') ?? today,
      followUpOn: followUpDate(db, today),
    };
    return page(reviewPage(db, today, startValues(start)));
  } catch (error) {
    return failedPage(context, error, CARD_READ_ACTION, (values) =>
      newCardPage(db, {
        today,
        companyId: values.get('companyId') ?? '',
        sample: false,
        demo: context.auth.mode === 'demo',
      }),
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
    return redirect(`${contactPath(result.contactId)}?cardSaved=${input.followUpOn ?? 'none'}`);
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
        }),
      );
    },
  },
  { method: 'POST', pattern: CARD_READ_ACTION, access: 'writer', handler: readCard },
  { method: 'POST', pattern: CARD_SAVE_ACTION, access: 'writer', handler: saveCard },
];

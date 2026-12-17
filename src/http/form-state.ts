import { AsyncLocalStorage } from 'node:async_hooks';
import { joinSentences, namedIssue } from '../commands/messages.ts';

/** What a failed form POST leaves behind for the re-rendered page. */
export type FormState = {
  formId: string;
  values: URLSearchParams;
  message: string;
  /** Per-field problems from validation, composed with the form's labels in the banner. */
  issues: ReadonlyArray<{ path: string; text: string }>;
  /** The record changed under the user: their edits are kept, saving again replaces the newer version. */
  stale: boolean;
  /** A duplicate create was refused: the record that is already there. */
  existing?: { type: 'company' | 'contact'; id: string };
  /** Field name to label, filled in by `postForm` while the page renders. */
  labels: Map<string, string>;
};

type RequestScope = { pagePath: string; form?: FormState; phone?: boolean; tips?: number };

const scope = new AsyncLocalStorage<RequestScope>();

export function withScope<Result>(
  pagePath: string,
  form: FormState | undefined,
  run: () => Result,
  phone = false,
): Result {
  return scope.run({ pagePath, form, phone }, run);
}

/** The next hover tip's number on this page: 1, 2, 3… per request, so a page renders the same twice. */
export function nextTipNumber(): number | undefined {
  const store = scope.getStore();
  if (store === undefined) {
    return undefined;
  }
  store.tips = (store.tips ?? 0) + 1;
  return store.tips;
}

/** Whether the request came from a phone browser, which gets shorter pages of a list. */
export function isPhoneRequest(): boolean {
  return scope.getStore()?.phone === true;
}

/** A browser that calls itself mobile (iPhone Safari, Android Chrome). */
export function phoneAgent(userAgent: string | undefined): boolean {
  return /\bMobile\b/.test(userAgent ?? '');
}

/**
 * The page being drawn, with its query. A page reached by a picker's Find button carries the
 * original page in `_page`; that is the page forms post back to and name as theirs.
 */
export function currentPagePath(): string | undefined {
  const path = scope.getStore()?.pagePath;
  const query = path === undefined ? null : new URL(path, 'http://local').searchParams;
  const original = query?.has('_find') ? query.get('_page') : null;
  return original?.startsWith('/') && !original.startsWith('//') ? original : path;
}

/** The values a picker's Find button submitted (GET), shaped like a form that is being drawn again. */
function findState(pagePath: string | undefined, formId: string): FormState | undefined {
  const query = new URL(pagePath ?? '/', 'http://local').searchParams;
  if (!query.has('_find') || query.get('_form') !== formId) {
    return undefined;
  }
  return { formId, values: query, message: '', issues: [], stale: false, labels: new Map() };
}

/** The failed (or Find-reloaded) form's state, when `formId` is the form that was submitted. */
export function submittedForm(formId: string): FormState | undefined {
  const store = scope.getStore();
  if (!store?.form) {
    return findState(store?.pagePath, formId);
  }
  return store.form.formId === formId ? store.form : undefined;
}

export function formLabel(path: string, labels: Map<string, string>): string | undefined {
  const label =
    labels.get(path) ??
    labels.get(path.replace(/Cents$/, 'Dollars')) ??
    labels.get(path.replace(/BasisPoints$/, 'Percent'));
  return label?.replace(/ \(required\)$/, '');
}

/** The error text with each field named by the form's own label, falling back to the plain message. */
function labelled(form: FormState): string {
  const named = form.issues.map(({ path, text }) => {
    const label = formLabel(path, form.labels);
    return path === '' ? text : label && namedIssue(label, text);
  });
  return named.length > 0 && named.every(Boolean) ? joinSentences(named as string[]) : form.message;
}

const STALE_MESSAGE =
  'This record changed since you opened it. Your edits are kept below. Saving again will replace the newer version.';

/**
 * "Couldn't save: Amount must be text." or, when the first problem is a whole sentence about a named
 * field, "Couldn't save Notes: this looks like an account or routing number. ..."
 */
function couldNotSave(form: FormState): string {
  const first = form.issues[0];
  const label = first && first.path !== '' ? formLabel(first.path, form.labels) : undefined;
  const namesField = label !== undefined && /^[A-Z]/.test(first?.text ?? '');
  return `Couldn't save${namesField ? ' ' : ': '}${labelled(form)}`;
}

export type Banner = {
  message: string;
  discardHref?: string;
  existing?: FormState['existing'];
};

/** The error banner for the page being rendered, if a form just failed. */
export function currentBanner(): Banner | undefined {
  const store = scope.getStore();
  const form = store?.form;
  if (!form) {
    return undefined;
  }
  if (form.stale) {
    // A command may explain the change itself; the gateway's own version message is generic.
    const specific = form.message.startsWith('Stale version') ? STALE_MESSAGE : form.message;
    return { message: specific, discardHref: store.pagePath };
  }
  return { message: couldNotSave(form), existing: form.existing };
}

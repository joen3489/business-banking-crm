import { namedIssue } from '../commands/messages.ts';
import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { formLabel } from './form-state.ts';
import type { FormState } from './form-state.ts';
import { companyPath, contactPath } from './paths.ts';

/** A problem with one field, shown right beside it; a duplicate also links to the record already there. */
export type FieldError = { text: string; href?: string; linkText?: string };

/** The create-form field a duplicate refusal is about. */
const DUPLICATE_FIELD = { company: 'legalName', contact: 'email' } as const;

function issueName(path: string): string[] {
  return [path, path.replace(/Cents$/, 'Dollars'), path.replace(/BasisPoints$/, 'Percent')];
}

/** What a failed form said about the field called `name`, if anything. */
export function fieldErrorFor(failed: FormState, name: string): FieldError | undefined {
  const { existing } = failed;
  if (existing && DUPLICATE_FIELD[existing.type] === name) {
    const href = existing.type === 'company' ? companyPath(existing.id) : contactPath(existing.id);
    return { text: failed.message, href, linkText: `Open the existing ${existing.type}` };
  }
  const issue = failed.issues.find(({ path }) => path !== '' && issueName(path).includes(name));
  if (!issue) {
    return undefined;
  }
  const label = formLabel(issue.path, failed.labels);
  return { text: label ? namedIssue(label, issue.text) : issue.text };
}

/** The attributes that tie an input to its error text, and the error text itself. */
export function errorNote(
  name: string,
  error: FieldError | undefined,
): { attributes: SafeHtml | ''; note: SafeHtml | '' } {
  if (!error) {
    return { attributes: '', note: '' };
  }
  const id = `${name}-error`;
  const link = error.href ? html` <a href="${error.href}">${error.linkText}</a>` : '';
  return {
    attributes: html`aria-invalid="true" aria-describedby="${id}"`,
    note: html`<span class="field-error" id="${id}">${error.text}${link}</span>`,
  };
}

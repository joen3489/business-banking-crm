import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

/** An email address as a mailto link, so a tap opens Mail. Empty stays empty. */
export function emailLink(address: string | null | undefined): SafeHtml | '' {
  return address ? html`<a href="${`mailto:${address}`}">${address}</a>` : '';
}

/** A phone number as a tel link, so a tap calls. The dialled number keeps digits, + and nothing else. */
export function phoneLink(number: string | null | undefined): SafeHtml | string {
  if (!number) {
    return '';
  }
  const dial = number.replace(/[^\d+]/g, '');
  return dial ? html`<a href="${`tel:${dial}`}">${number}</a>` : number;
}

/** A contact method's value as the right link for its kind. */
export function methodLink(kind: string, value: string): SafeHtml | string {
  if (kind === 'email') {
    return emailLink(value);
  }
  return kind === 'phone' ? phoneLink(value) : value;
}

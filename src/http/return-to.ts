import { safeReturnTo } from '../auth/entra.ts';

/**
 * The `returnTo` the page a form sat on was opened with (`_page` carries that page with its query),
 * when it is a safe path on this site. A task page opened from a deal, or a deal's log form opened
 * from a task, sends the banker back where they came from.
 */
export function pageReturnTo(form: URLSearchParams): string | null {
  const page = form.get('_page');
  if (!page?.startsWith('/')) {
    return null;
  }
  const asked = new URL(page, 'http://local').searchParams.get('returnTo');
  return asked !== null && safeReturnTo(asked) === asked ? asked : null;
}

/** The path with `?saved=<name>` set, so the page it opens draws that confirmation. */
export function withSaved(path: string, name: string): string {
  const url = new URL(path, 'http://local');
  url.searchParams.set('saved', name);
  return `${url.pathname}${url.search}${url.hash}`;
}

import { AsyncLocalStorage } from 'node:async_hooks';

const policy = new AsyncLocalStorage<{ csvAllowed: boolean }>();

/** Runs a request with the viewer's CSV permission known, so pages can leave out download links. */
export function withCsvPolicy<Result>(csvAllowed: boolean, run: () => Result): Result {
  return policy.run({ csvAllowed }, run);
}

/** True while drawing a page for a role that may not download CSV. */
export function csvLinksHidden(): boolean {
  return policy.getStore()?.csvAllowed === false;
}

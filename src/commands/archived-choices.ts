import { CHOICE_LISTS } from '../domain/vocab.ts';
import type { ArchivedUse } from '../domain/choices.ts';
import { AppError } from '../errors.ts';
import type { HandlerOutcome } from './gateway.ts';

function holdsValue(record: unknown, value: string): boolean {
  if (record === null || typeof record !== 'object') {
    return false;
  }
  return Object.values(record as Record<string, unknown>).includes(value);
}

/**
 * An archived choice is refused on a new value, but a record that already holds it stays editable.
 * Validation lets archived values through and notes them; after the handler runs, each must be on
 * the record as it was before the change.
 */
export function requireArchivedChoicesAlreadyHeld(
  uses: readonly ArchivedUse[],
  outcome: HandlerOutcome,
): void {
  const befores = [outcome, ...(outcome.related ?? [])].map((entry) => entry.before);
  for (const use of uses) {
    if (!befores.some((before) => holdsValue(before, use.value))) {
      const title =
        CHOICE_LISTS.find((entry) => entry.name === use.list)?.title ??
        (use.list === 'product' ? 'Products' : use.list);
      throw new AppError(
        400,
        `"${use.label}" is archived and cannot be chosen now. Pick a current value from ${title.toLowerCase()}.`,
      );
    }
  }
}

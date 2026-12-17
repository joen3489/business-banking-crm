import type { z } from 'zod';
import { formatCents } from '../money.ts';

type Issue = z.core.$ZodIssue;

const MAX_SHOWN = 3;

/** `purchasePriceCents` becomes "Purchase price", `ownerPartyId` becomes "Owner". */
export function fieldLabel(path: readonly PropertyKey[]): string {
  const name = String(path.filter((part) => typeof part === 'string').at(-1) ?? '');
  const words = name
    .replace(/(Cents|BasisPoints|PartyId|Id)$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return words === '' ? 'This value' : words.charAt(0).toUpperCase() + words.slice(1);
}

function lastKey(issue: Issue): string {
  return String(issue.path.at(-1) ?? '');
}

function invalidNumber(key: string): string {
  if (key.endsWith('Cents')) {
    return `must be a dollar amount like 1,500.00.`;
  }
  return key.endsWith('BasisPoints') ? `must be a percent like 6.5.` : `must be a whole number.`;
}

function typeMessage(issue: Issue & { code: 'invalid_type' }): string {
  if (/received (null|undefined)/.test(issue.message)) {
    return `is required.`;
  }
  return issue.expected === 'string' ? `must be text.` : invalidNumber(lastKey(issue));
}

function rangeMessage(issue: Issue & { code: 'too_small' | 'too_big' }): string {
  const isMin = issue.code === 'too_small';
  if (issue.origin === 'string' || issue.origin === 'array') {
    return isMin ? `is required.` : `must be ${String(issue.maximum)} characters or fewer.`;
  }
  const limit = isMin ? issue.minimum : issue.maximum;
  const isCents = lastKey(issue).endsWith('Cents') && typeof limit === 'number';
  const shown = isCents ? formatCents(limit) : String(limit);
  return `must be at ${isMin ? 'least' : 'most'} ${shown}.`;
}

function formatMessage(issue: Issue & { code: 'invalid_format' }): string {
  if (issue.format === 'regex' && /\\d\{4\}-\\d\{2\}/.test(String(issue.pattern))) {
    return `must be a date (YYYY-MM-DD).`;
  }
  const isId = issue.format === 'uuid' || issue.format === 'guid';
  return isId ? `is not a valid selection.` : `is not in a valid format.`;
}

function customMessage(issue: Issue): string {
  if (issue.message === 'must be a real date') {
    return `must be a date (YYYY-MM-DD).`;
  }
  return issue.message === 'Invalid input' ? `is not valid.` : `${issue.message}.`;
}

/** What is wrong with a value, without the field's label: "must be a percent like 6.5." */
function issueText(issue: Issue): string {
  switch (issue.code) {
    case 'invalid_type':
      return typeMessage(issue);
    case 'too_small':
    case 'too_big':
      return rangeMessage(issue);
    case 'invalid_value': {
      const choices = issue.values.map((value) => String(value).replaceAll('_', ' '));
      return `must be one of: ${choices.join(', ')}.`;
    }
    case 'invalid_format':
      return formatMessage(issue);
    case 'unrecognized_keys':
      return `Unrecognized fields: ${issue.keys.join(', ')}.`;
    case 'custom':
      return customMessage(issue);
    default:
      return 'is not valid.';
  }
}

/** `path` is dotted. An empty path means `text` is already a whole sentence. */
export type FieldIssue = { path: string; text: string };

export function fieldIssues(issues: readonly Issue[]): FieldIssue[] {
  return issues.map((issue) => {
    const text = issueText(issue);
    const path = issue.path.join('.');
    if (issue.code === 'unrecognized_keys') {
      return { path: '', text };
    }
    if (issue.code === 'invalid_value' && issue.values.length === 1 && issue.values[0] === true) {
      return { path: '', text: 'Tick the confirm box to continue.' };
    }
    return path === '' ? { path, text: `${fieldLabel([])} ${text}` } : { path, text };
  });
}

/** "This looks like" becomes "this looks like"; a leading acronym such as "SBA" is kept. */
export function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/**
 * One problem named by its field. A text that reads as a whole sentence ("This looks like an
 * account number.") follows the label after a colon; a predicate ("must be text.") follows it
 * directly: "Notes: this looks like an account number." and "Amount must be text."
 */
export function namedIssue(label: string, text: string): string {
  return /^[A-Z]/.test(text) ? `${label}: ${lowerFirst(text)}` : `${label} ${text}`;
}

/** Joins sentences: the first three, then a count of the rest. */
export function joinSentences(sentences: readonly string[]): string {
  const shown = sentences.slice(0, MAX_SHOWN).join(' ');
  const more = sentences.length - MAX_SHOWN;
  return more > 0 ? `${shown} (and ${more} more)` : shown;
}

export function describeIssues(issues: readonly Issue[]): string {
  const found = fieldIssues(issues);
  const sentences = found.map(({ path, text }, index) => {
    const label = fieldLabel(issues[index]?.path ?? []);
    return path === '' ? text : namedIssue(label, text);
  });
  return joinSentences(sentences);
}

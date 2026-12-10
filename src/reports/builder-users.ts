import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { likePattern } from '../http/pages/filters.ts';
import type { BuilderDefinition, ReportFilter } from './builder-definition.ts';
import type { BuilderObject } from './builder-fields.ts';

/** A user filter value that stands for whoever runs the report. */
export const ME = '@me';
export const ME_LABEL = 'Me (whoever runs the report)';
/** Up to this many users a user filter is a choice list; past it, a text box. */
export const USER_LIST_LIMIT = 200;

const SINGLE_VALUE_OPERATORS = ['eq', 'neq'];

type UserRow = { id: string; display_name: string; email: string };

function isUserField(object: BuilderObject, key: string): boolean {
  return object.fields.some((field) => field.key === key && field.type === 'user');
}

/** Swaps `@me` for the viewer's id in a user filter; refuses it when nobody is running the report. */
export function withViewer(filter: ReportFilter, viewerId: string | undefined): ReportFilter {
  const parts = filter.value.split(',').map((part) => part.trim());
  if (!parts.includes(ME)) {
    return filter;
  }
  if (!viewerId) {
    throw new AppError(400, 'A filter on "Me" needs a signed-in user to run it.');
  }
  return { ...filter, value: parts.map((part) => (part === ME ? viewerId : part)).join(',') };
}

export function userCount(db: DatabaseSync): number {
  const row = db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
  return row.n;
}

/** The email shown in a text box for a user id, so what is shown is unique and resolves back to it. */
export function emailOf(db: DatabaseSync, value: string): string {
  const row = db.prepare('SELECT email FROM users WHERE id = ?').get(value) as
    { email: string } | undefined;
  return row?.email ?? value;
}

function matchUsers(db: DatabaseSync, term: string): UserRow[] {
  const pattern = likePattern(term.toLowerCase());
  const rows = db
    .prepare(
      `SELECT id, display_name, email FROM users
       WHERE lower(display_name) LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\'
       ORDER BY display_name COLLATE NOCASE, id LIMIT 6`,
    )
    .all(pattern, pattern) as UserRow[];
  const lowered = term.toLowerCase();
  const exact = rows.filter(
    (row) => row.email === lowered || row.display_name.toLowerCase() === lowered,
  );
  return exact.length > 0 ? exact : rows;
}

type Resolved = { value: string } | { notice: string };

function resolveTerm(db: DatabaseSync, term: string): Resolved {
  if (term === ME || db.prepare('SELECT 1 FROM users WHERE id = ?').get(term)) {
    return { value: term };
  }
  const matches = matchUsers(db, term);
  const [only] = matches;
  if (!only) {
    return { notice: `No user matches "${term}".` };
  }
  if (matches.length === 1) {
    return { value: only.id };
  }
  const names = matches.map((row) => `${row.display_name} (${row.email})`).join(', ');
  return { notice: `Several match "${term}": ${names}. Type more of the name or the email.` };
}

/**
 * Turns a name or email typed into a user filter into the user's id. A term that matches no one,
 * or several people, is reported instead of guessed; the filter keeps what was typed.
 */
export function resolveUserFilters(
  db: DatabaseSync,
  definition: BuilderDefinition,
  object: BuilderObject,
): { definition: BuilderDefinition; notices: string[] } {
  const notices: string[] = [];
  const filters = definition.filters.map((filter) => {
    const term = filter.value.trim();
    if (!isUserField(object, filter.field) || !term) {
      return filter;
    }
    if (!SINGLE_VALUE_OPERATORS.includes(filter.op)) {
      return filter;
    }
    const found = resolveTerm(db, term);
    if ('notice' in found) {
      notices.push(found.notice);
      return filter;
    }
    return { ...filter, value: found.value };
  });
  return { definition: { ...definition, filters }, notices };
}

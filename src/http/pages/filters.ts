export type SqlClause = { sql: string; params: string[] };

/** A LIKE pattern that matches the text literally (use with `ESCAPE '\'`). */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * The owner filter of a list: `mine` is the signed-in user, `unassigned` or `none` is no owner,
 * another value is that user's id, and empty is no filter.
 */
export function ownerFilter(column: string, owner: string, actorId: string): SqlClause | null {
  if (owner === 'unassigned' || owner === 'none') {
    return { sql: `${column} IS NULL`, params: [] };
  }
  if (!owner) {
    return null;
  }
  return { sql: `${column} = ?`, params: [owner === 'mine' ? actorId : owner] };
}

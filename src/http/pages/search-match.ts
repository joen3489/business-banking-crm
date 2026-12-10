import { likePattern } from './filters.ts';

export const LIKE = "LIKE ? ESCAPE '\\'";

const SEPARATORS = ["'-'", "'.'", "','", "'/'", "'@'", "';'", "':'", "'('", "')'"];
const WHITESPACE = ['char(10)', 'char(13)', 'char(9)'];

/** The lowercase words of a text: runs of letters and digits. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The column text with its separators turned to spaces, so a word can start after any of them. */
function spaced(expression: string): string {
  let text = `lower(${expression})`;
  for (const separator of [...SEPARATORS, ...WHITESPACE]) {
    text = `replace(${text}, ${separator}, ' ')`;
  }
  return `(' ' || ${text})`;
}

export type Clause = { sql: string; params: string[] };

/**
 * Words in any order, each the start of a word in the text; or the whole query as a fragment of
 * it, which keeps a search for part of a word or an email working.
 */
export function wordMatch(expression: string, query: string): Clause {
  const words = wordsOf(query);
  const whole = likePattern(query.trim().toLowerCase());
  const fragment = `lower(${expression}) ${LIKE}`;
  if (words.length === 0) {
    return { sql: fragment, params: [whole] };
  }
  const each = words.map(() => `${spaced(expression)} ${LIKE}`).join(' AND ');
  return {
    sql: `((${each}) OR ${fragment})`,
    params: [...words.map((word) => likePattern(` ${word}`)), whole],
  };
}

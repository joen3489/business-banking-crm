import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { wordsOf } from './search-match.ts';

const MIN_WORD = 4;
const MAX_DISTANCE = 2;
const ENDINGS = ['ery', 'ing', 'ers', 'er', 'ed', 'es', 's', 'y'];

/** The number of single-letter edits between two words, or more than `limit` when it is further. */
export function editDistance(first: string, second: string, limit = MAX_DISTANCE): number {
  if (Math.abs(first.length - second.length) > limit) {
    return limit + 1;
  }
  let previous = Array.from({ length: second.length + 1 }, (_, index) => index);
  for (let row = 1; row <= first.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= second.length; column += 1) {
      const same = first[row - 1] === second[column - 1] ? 0 : 1;
      current[column] = Math.min(
        (previous[column] ?? 0) + 1,
        (current[column - 1] ?? 0) + 1,
        (previous[column - 1] ?? 0) + same,
      );
    }
    previous = current;
  }
  return previous[second.length] ?? limit + 1;
}

/** A word without its common ending, so "brewery" and "brewing" meet at "brew". */
function stemOf(word: string): string {
  const ending = ENDINGS.find(
    (suffix) => word.endsWith(suffix) && word.length - suffix.length >= 3,
  );
  return ending ? word.slice(0, word.length - ending.length) : word;
}

/** The words the viewer's names are made of, each in the capitals it is written with. */
function vocabulary(db: DatabaseSync, sight: Sight): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT legal_name || ' ' || coalesce(dba_name, '') AS name FROM companies
       UNION ALL SELECT display_name FROM contacts
       UNION ALL SELECT d.name FROM deals d WHERE ${visibleSql(sight, 'deals', 'd')}
       UNION ALL SELECT name FROM referral_sources`,
    )
    .all() as { name: string }[];
  const words = new Map<string, string>();
  for (const { name } of rows) {
    for (const original of name.match(/[\p{L}\p{N}]+/gu) ?? []) {
      const key = original.toLowerCase();
      if (key.length >= MIN_WORD && !words.has(key)) {
        words.set(key, original);
      }
    }
  }
  return words;
}

function closestWord(word: string, known: Map<string, string>): string | null {
  let best: { key: string; distance: number } | null = null;
  for (const key of [...known.keys()].sort()) {
    const sameStem = stemOf(word) === stemOf(key);
    const distance = sameStem ? 0 : editDistance(word, key);
    if (distance <= MAX_DISTANCE && (!best || distance < best.distance)) {
      best = { key, distance };
    }
  }
  return best ? (known.get(best.key) ?? null) : null;
}

/**
 * A corrected query for one that found nothing: every word that starts no known word, and is
 * four or more letters, becomes its closest known word (two edits at most). Null when no word can
 * be corrected, or when a word is too short to guess at.
 */
export function suggestQuery(db: DatabaseSync, sight: Sight, query: string): string | null {
  const known = vocabulary(db, sight);
  let changed = false;
  const fixed: string[] = [];
  for (const word of wordsOf(query)) {
    const starts = [...known.keys()].some((key) => key.startsWith(word));
    const closest = !starts && word.length >= MIN_WORD ? closestWord(word, known) : null;
    changed ||= closest !== null;
    fixed.push(closest ?? word);
  }
  return changed ? fixed.join(' ') : null;
}

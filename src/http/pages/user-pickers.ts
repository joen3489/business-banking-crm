import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf, unitVisible } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import type { Picker, PickerOptions } from './picker.ts';
import { userOptions } from './widgets.ts';
import type { Option } from './widgets.ts';

/** Ids of the users the viewer may see: those whose home team is in sight, and the viewer. */
export function seenUserIds(db: DatabaseSync, sight: Sight): Set<string> {
  const users = db.prepare('SELECT id, unit_id FROM users').all() as {
    id: string;
    unit_id: string;
  }[];
  const seen = users.filter((user) => user.id === sight.userId || unitVisible(sight, user.unit_id));
  return new Set(seen.map((user) => user.id));
}

/** Owner and officer pickers: only people in teams the viewer can see, so a walled team's names stay hidden. */
export function seenUserOptions(db: DatabaseSync, sight: Sight): Option[] {
  const everyone = userOptions(db);
  if (sight.all) {
    return everyone;
  }
  const seen = seenUserIds(db, sight);
  const filtered = everyone.filter(([id]) => seen.has(id));
  const { picker } = everyone as PickerOptions;
  if (!picker) {
    return filtered;
  }
  // Keep the typeahead, but only ever suggest or name people the viewer sees.
  const narrowed: Picker = {
    ...picker,
    total: filtered.length > 0 ? filtered.length : picker.total,
    matches: (term) => picker.matches(term).filter(([id]) => seen.has(id)),
    labelOf: (id) => (seen.has(id) ? picker.labelOf(id) : undefined),
  };
  return Object.assign(filtered, { picker: narrowed });
}

export function seenUserOptionsFor(db: DatabaseSync, actor: Actor): Option[] {
  return seenUserOptions(db, sightOf(db, actor));
}

/** Merge fields for email templates: replaced the same way every time, never guessed. */
export const MERGE_FIELDS = [
  'contact.first_name',
  'contact.last_name',
  'contact.full_name',
  'company.name',
  'deal.name',
  'deal.amount',
  'deal.outstanding_items',
  'banker.name',
  'banker.email',
  'today',
] as const;

export type MergeField = (typeof MERGE_FIELDS)[number];
/** A value is null when the record the email started from has nothing for that field. */
export type MergeValues = Record<MergeField, string | null>;

const TOKEN = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g;

function isKnown(name: string): name is MergeField {
  return (MERGE_FIELDS as readonly string[]).includes(name);
}

export type Filled = { text: string; unknown: string[]; missing: string[] };

/**
 * Replaces each known field that has a value. An unknown field, or a known one with no value, is
 * left in the text as typed, and is named in `unknown` or `missing` so the page can flag it.
 */
export function fillMergeFields(text: string, values: MergeValues): Filled {
  const unknown = new Set<string>();
  const missing = new Set<string>();
  const filled = text.replace(TOKEN, (token, name: string) => {
    if (!isKnown(name)) {
      unknown.add(name);
      return token;
    }
    const value = values[name];
    if (value === null || value === '') {
      missing.add(name);
      return token;
    }
    return value;
  });
  return { text: filled, unknown: [...unknown], missing: [...missing] };
}

/** Every merge-shaped field still in the text, once each, in order. */
export function leftoverFields(text: string): string[] {
  return [...new Set([...text.matchAll(TOKEN)].map((match) => match[1] ?? ''))];
}

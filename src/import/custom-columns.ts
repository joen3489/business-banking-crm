import type { DatabaseSync } from 'node:sqlite';
import { activeChoices } from '../domain/choices.ts';
import { customFields, fieldVocabulary } from '../domain/custom-fields.ts';
import type { CustomField, CustomObject } from '../domain/custom-fields.ts';
import { parseDollars, parsePercent } from '../money.ts';
import { isSensitiveHeader, parseDateCell, CellError } from './mappings.ts';
import type { Kind } from './mappings.ts';

/** The record type each import kind creates, for the kinds that carry custom fields. */
const CUSTOM_OF_KIND: Partial<Record<Kind, CustomObject>> = {
  companies: 'company',
  contacts: 'contact',
  deals: 'deal',
  loans: 'loan',
};

export type CustomColumn = { header: string; field: CustomField };

export function customObjectOf(kind: Kind): CustomObject | undefined {
  return CUSTOM_OF_KIND[kind];
}

const same = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

/** CSV headers that name an active custom field of the imported record type, by label or key. */
export function customColumns(
  db: DatabaseSync,
  kind: Kind,
  headers: readonly string[],
  taken: ReadonlySet<string>,
): CustomColumn[] {
  const object = CUSTOM_OF_KIND[kind];
  if (!object) {
    return [];
  }
  const fields = customFields(db, object);
  return headers.flatMap((header) => {
    const field = fields.find((item) => same(item.label, header) || same(item.key, header));
    const usable = field && !taken.has(header) && !isSensitiveHeader(header);
    return usable ? [{ header, field }] : [];
  });
}

function choiceKey(field: CustomField, text: string): string {
  const match = activeChoices(fieldVocabulary(field)).find(
    ([key, label]) => same(key, text) || same(label, text),
  );
  if (!match) {
    throw new CellError(`"${text}" is not one of the choices for ${field.label}`);
  }
  return match[0];
}

/** A percent cell as the command reads it ("51.5%" becomes "51.5"); the command stores basis points. */
function percentText(field: CustomField, text: string): string {
  const plain = text.replace(/\s|%/g, '');
  if (Number.isNaN(parsePercent(plain))) {
    throw new CellError(`"${text}" is not a percent for ${field.label}`);
  }
  return plain;
}

function userId(db: DatabaseSync, field: CustomField, text: string): string {
  const row = db
    .prepare(
      "SELECT id FROM users WHERE status = 'active' AND (email = ? COLLATE NOCASE OR display_name = ? COLLATE NOCASE)",
    )
    .all(text, text) as { id: string }[];
  if (row.length !== 1 || !row[0]) {
    throw new CellError(`"${text}" does not name exactly one active user for ${field.label}`);
  }
  return row[0].id;
}

function importedText(db: DatabaseSync, field: CustomField, text: string): string {
  switch (field.kind) {
    case 'money': {
      const cents = parseDollars(text.replace(/\s/g, ''));
      if (Number.isNaN(cents)) {
        throw new CellError(`"${text}" is not a dollar amount for ${field.label}`);
      }
      return String(cents);
    }
    case 'date':
      return String(parseDateCell(text));
    case 'percent':
      return percentText(field, text);
    case 'choice':
      return choiceKey(field, text);
    case 'multi_choice':
      return text
        .split(/[;,]/)
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => choiceKey(field, part))
        .join(',');
    case 'user':
      return userId(db, field, text);
    default:
      return text;
  }
}

/** The values a row's custom columns carry, read for their kind; an empty cell is left alone. */
export function customValueInputs(
  db: DatabaseSync,
  columns: readonly CustomColumn[],
  cells: Record<string, string>,
): { fieldId: string; value: string }[] {
  return columns.flatMap(({ header, field }) => {
    const text = (cells[header] ?? '').trim();
    if (text === '') {
      return [];
    }
    try {
      return [{ fieldId: field.id, value: importedText(db, field, text) }];
    } catch (error) {
      throw error instanceof CellError ? new CellError(`${header}: ${error.message}`) : error;
    }
  });
}

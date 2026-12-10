import type { DatabaseSync } from 'node:sqlite';
import type { CustomField } from '../../domain/custom-fields.ts';
import { displayValue } from './custom-details.ts';

const PREFIX = 'custom:';

/** Reads the custom-field entries of audit images ("custom:<field id>") as labels and formatted values. */
export type CustomChangeReader = {
  isCustom: (field: string) => boolean;
  label: (field: string) => string;
  text: (field: string, value: unknown) => string;
};

export function customChangeReader(db: DatabaseSync): CustomChangeReader {
  const fields = new Map(
    (db.prepare('SELECT * FROM custom_fields').all() as CustomField[]).map((row) => [row.id, row]),
  );
  const fieldOf = (key: string) => fields.get(key.slice(PREFIX.length));
  return {
    isCustom: (field) => field.startsWith(PREFIX),
    label: (field) => fieldOf(field)?.label ?? 'Removed field',
    text: (field, value) => {
      const found = fieldOf(field);
      if (value === null || value === undefined || value === '') {
        return 'none';
      }
      return found ? displayValue(db, found, String(value)) : String(value);
    },
  };
}

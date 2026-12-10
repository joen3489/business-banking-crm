import { z } from 'zod';
import { federalReserveHolidays } from '../domain/holidays.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry } from './gateway.ts';
import {
  ADMIN_ONLY,
  idField,
  insertRow,
  isoDate,
  reload,
  requireRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const TABLE = 'holidays';
const nameField = z.string().trim().min(1).max(120);

export const holidayAdd = defineCommand({
  schema: z.strictObject({ date: isoDate, name: nameField }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    const taken = db.prepare('SELECT 1 FROM holidays WHERE on_date = ?').get(input.date);
    if (taken) {
      throw new AppError(409, 'That date is already a holiday');
    }
    const id = insertRow(db, TABLE, now, {
      on_date: input.date,
      name: input.name,
      created_by: actor.id,
    });
    return reload(db, TABLE, 'holiday', id, null);
  },
});

export const holidayRemove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf(TABLE),
  handler: ({ db, input }) => {
    const before = requireRow<Row>(db, TABLE, input.id, 'Holiday');
    db.prepare('DELETE FROM holidays WHERE id = ?').run(input.id);
    return {
      recordType: 'holiday',
      recordId: input.id,
      before,
      after: null,
      result: { id: input.id },
    };
  },
});

/** Adds the Federal Reserve holidays of a year; dates already in the calendar are left as they are. */
export const holidayAddFederal = defineCommand({
  schema: z.strictObject({ year: z.number().int().min(2000).max(2100) }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    const related: AuditEntry[] = [];
    for (const holiday of federalReserveHolidays(input.year)) {
      const taken = db.prepare('SELECT 1 FROM holidays WHERE on_date = ?').get(holiday.date);
      if (!taken) {
        const id = insertRow(db, TABLE, now, {
          on_date: holiday.date,
          name: holiday.name,
          created_by: actor.id,
        });
        related.push({
          recordType: 'holiday',
          recordId: id,
          before: null,
          after: { id, on_date: holiday.date, name: holiday.name },
        });
      }
    }
    return {
      recordType: 'holiday_calendar',
      recordId: String(input.year),
      before: null,
      after: null,
      result: { year: input.year, added: related.length },
      related,
    };
  },
});

export const holidayCommands = {
  'holiday.add': holidayAdd,
  'holiday.remove': holidayRemove,
  'holiday.addFederal': holidayAddFederal,
};

import { addDays } from './key-dates.ts';

type Labels = readonly (readonly [string, string])[];

/** A vendor's standing. Managers change it; "do not use" vendors cannot be engaged on a deal. */
export const VENDOR_STATUSES: Labels = [
  ['approved', 'Approved'],
  ['on_watch', 'On watch'],
  ['do_not_use', 'Do not use'],
];

export const ENGAGEMENT_STATUSES: Labels = [
  ['ordered', 'Ordered'],
  ['received', 'Received'],
  ['cancelled', 'Cancelled'],
];

/** A report ordered more than this many days ago and not yet received is overdue. */
export const OVERDUE_AFTER_DAYS = 21;

export function statusLabel(labels: Labels, key: string): string {
  return labels.find(([value]) => value === key)?.[1] ?? key;
}

/** Orders placed before this date are overdue when still unreceived. */
export function overdueCutoff(today: string): string {
  return addDays(today, -OVERDUE_AFTER_DAYS);
}

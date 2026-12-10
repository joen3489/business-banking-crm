import { VENDOR_CATEGORIES, labelOf } from '../../domain/vocab.ts';
import { VENDOR_STATUSES, statusLabel } from '../../domain/vendors.ts';
import type { SafeHtml } from '../html.ts';
import { pill } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';

const TONES: Record<string, Tone> = { approved: 'good', on_watch: 'warn', do_not_use: 'bad' };

export function vendorStatusPill(status: string): SafeHtml {
  return pill(statusLabel(VENDOR_STATUSES, status), TONES[status] ?? 'neutral');
}

/** "Appraiser, Title" from a comma-joined list of stored category values. */
export function categoryNames(joined: string | null): string {
  const keys = (joined ?? '').split(',').filter(Boolean).sort();
  return keys.map((key) => labelOf(VENDOR_CATEGORIES, key)).join(', ');
}

/** Average days to one decimal, or a dash when nothing was received yet. */
export function averageDays(days: number | null): string {
  return days === null ? '—' : `${(Math.round(days * 10) / 10).toFixed(1)} days`;
}

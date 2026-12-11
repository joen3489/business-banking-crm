import type { RunRow } from '../../tableau/feeds.ts';
import type { SafeHtml } from '../html.ts';
import { pill } from './layout-widgets.ts';

const LABELS: Record<RunRow['status'], [text: string, tone: 'good' | 'bad' | 'warn' | 'neutral']> =
  {
    ok: ['OK', 'good'],
    partial: ['Partial', 'warn'],
    failed: ['Failed', 'bad'],
    running: ['Running', 'neutral'],
  };

/** The status of a run as a pill: a partial run is flagged, never shown as OK. */
export function runPill(status: RunRow['status']): SafeHtml {
  const [text, tone] = LABELS[status];
  return pill(text, tone);
}

import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { isPhoneRequest } from '../form-state.ts';
import { SafeHtml as Markup, html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { sectionNav } from './record-bar.ts';
import type { SectionLink } from './record-bar.ts';
import type { SectionCounts } from './record-counts.ts';
import type { PanelExtras, RecordPanel } from './panels.ts';

/**
 * How a record page presents a panel: its anchor id and label, whether the section bar links to
 * it, and whether it folds. A fold is open when it has content and the page is not on a phone;
 * a `closed` fold is always shut.
 */
export type SectionInfo = {
  id: string;
  label: string;
  nav?: boolean;
  fold?: 'auto' | 'closed';
};

export type Slot = { info?: SectionInfo; out: SafeHtml | '' };

const SECTIONS = new Map<RecordPanel, SectionInfo>();

/** Registers how a panel is presented and hands the panel back, so the panel lists stay one entry per line. */
export function named(info: SectionInfo, panel: RecordPanel): RecordPanel {
  SECTIONS.set(panel, info);
  return panel;
}

export function drawSlots(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  extras: PanelExtras,
  panels: RecordPanel[],
): Slot[] {
  return panels.map((panel) => ({ info: SECTIONS.get(panel), out: panel(db, actor, id, extras) }));
}

/** A panel with nothing in it draws a one-line row, or says so in words. */
function isEmpty(out: SafeHtml): boolean {
  return out.value.includes('card empty-row') || out.value.includes('No changes yet.');
}

/** The one-line message of an empty panel, already escaped, so a folded header can say it. */
function emptyMessage(out: SafeHtml): SafeHtml {
  const found = /<span class="empty-message">([^<]*)<\/span>/.exec(out.value);
  return new Markup(found?.[1] ?? 'Nothing yet');
}

function shown(slot: Slot & { out: SafeHtml }): SafeHtml {
  const { info, out } = slot;
  if (!info) {
    return out;
  }
  if (!info.fold) {
    return html`<div class="record-section" id="sec-${info.id}">${out}</div>`;
  }
  const empty = isEmpty(out);
  const open = info.fold === 'auto' && !empty && !isPhoneRequest();
  const note = empty ? html` <span class="fold-note">${emptyMessage(out)}</span>` : '';
  return html`<details
    class="${empty ? 'fold fold-empty' : 'fold'}"
    id="sec-${info.id}"
    ${open ? 'open' : ''}
  >
    <summary>${info.label}${note}</summary>
    ${out}
  </details>`;
}

/** The section bar for the slots that ask for one, then the slots in order. */
export function layoutSections(
  slots: Slot[],
  counts: SectionCounts,
): { nav: SafeHtml; body: SafeHtml[] } {
  const present = slots.filter((slot): slot is Slot & { out: SafeHtml } => slot.out !== '');
  const links: SectionLink[] = present.flatMap(({ info }) =>
    info?.nav
      ? [{ id: info.id, label: info.label, count: counts[info.id as keyof SectionCounts] }]
      : [],
  );
  return { nav: sectionNav(links), body: present.map(shown) };
}

import { html } from './html.ts';
import type { SafeHtml } from './html.ts';

/** Small line icons (24px grid, drawn with a stroke) for navigation and record headings. */
const ICONS: Record<string, string> = {
  home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
  tasks: 'M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  calendar: 'M3 5h18v16H3zM3 9h18M8 3v4M16 3v4',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
  mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
  inbox: 'M3 13h5l1 3h6l1-3h5M5 5h14l2 8v6H3v-6z',
  building: 'M4 21V4h10v17M14 9h6v12M8 8h2M8 12h2M8 16h2',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  folder: 'M3 7h6l2 2h10v10H3z',
  people:
    'M16 20v-2a4 4 0 0 0-8 0v2M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M20 20v-1.5a3.5 3.5 0 0 0-2.5-3.4',
  wallet: 'M3 7h18v12H3zM16 13h2M3 7l3-4h12l3 4',
  briefcase: 'M3 8h18v12H3zM9 8V5h6v3',
  file: 'M6 3h9l5 5v13H6zM14 3v6h6',
  chart: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  gauge: 'M4 18a8 8 0 1 1 16 0M12 18l4-6M3 18h18',
  grid: 'M3 3h8v8H3zM13 3h8v5h-8zM13 10h8v11h-8zM3 13h8v8H3z',
  key: 'M15 14a5 5 0 1 0-4.5-7L3 14.5V21h6v-3h3v-3zM17 8h.01',
  shield: 'M12 3l8 3v5c0 5-3 8-8 10-5-2-8-5-8-10V6zM9 12l2 2 4-4',
  archive: 'M3 5h18v4H3zM5 9v11h14V9M9 13h6',
  handshake: 'M2 12l5-5 4 3 3-3 3 1 5 4-6 6-3-2-2 2-3-2zM7 7l5 5',
  bank: 'M3 10h18L12 4zM5 10v8M10 10v8M14 10v8M19 10v8M3 20h18',
  camera: 'M3 8h4l2-3h6l2 3h4v12H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
  plus: 'M12 5v14M5 12h14',
  sliders: 'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4',
  meeting: 'M4 4h16v12H9l-5 4z',
  funnel: 'M3 4h18l-7 8v7l-4 2v-9z',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  flag: 'M5 21V4M5 4h12l-2 4 2 4H5',
  columns: 'M3 4h5v16H3zM10 4h5v10h-5zM17 4h4v6h-4z',
  pin: 'M12 21s-7-6-7-12a7 7 0 0 1 14 0c0 6-7 12-7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5',
};

export function icon(name: string): SafeHtml {
  return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="${ICONS[name] ?? ''}" />
  </svg>`;
}

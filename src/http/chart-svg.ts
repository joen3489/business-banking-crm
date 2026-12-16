import type { Chart, ChartUnit } from '../charts/types.ts';
import { formatTileDollars, formatWholeDollars } from '../money.ts';
import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { table } from './pages/table.ts';

const WIDTH = 420;
const HEIGHT = 240;
const LEFT = 46;
const RIGHT = 10;
const TOP = 12;
const BOTTOM = 34;
const PLOT_HEIGHT = HEIGHT - TOP - BOTTOM;
const PLOT_WIDTH = WIDTH - LEFT - RIGHT;
/** Series colours are the classes s1 to s4 in charts.css; the goal is drawn in ink. */
const SERIES_CLASS = ['s1', 's2', 's3', 's4'];
const TICKS = 4;

function axisText(unit: ChartUnit, value: number): string {
  return unit === 'dollars' ? formatTileDollars(value) : String(value);
}

function tableText(unit: ChartUnit, value: number | null): string {
  if (value === null) {
    return '';
  }
  return unit === 'dollars' ? formatWholeDollars(value) : String(value);
}

/** A round upper bound for the axis: 1, 2, 2.5 or 5 times a power of ten. */
export function niceMax(value: number): number {
  if (value <= 0) {
    return 1;
  }
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((candidate) => candidate * magnitude >= value) ?? 10;
  return step * magnitude;
}

function maxOf(chart: Chart): number {
  const stacked = chart.kind === 'stacked';
  const columns = chart.categories.map((_name, index) => {
    const values = chart.series.map((series) => series.values[index] ?? 0);
    return stacked ? values.reduce((sum, value) => sum + value, 0) : Math.max(0, ...values);
  });
  return Math.max(0, ...columns, ...(chart.goal ?? []).map((goal) => goal ?? 0));
}

function gridLines(chart: Chart, top: number): SafeHtml[] {
  return Array.from({ length: TICKS + 1 }, (_unused, index) => {
    const y = TOP + PLOT_HEIGHT - (PLOT_HEIGHT * index) / TICKS;
    const label = axisText(chart.unit, (top * index) / TICKS);
    return html`<line class="grid" x1="${LEFT}" x2="${WIDTH - RIGHT}" y1="${y}" y2="${y}" />
      <text class="axis" x="${LEFT - 6}" y="${y + 4}" text-anchor="end">${label}</text>`;
  });
}

function categoryLabels(chart: Chart, band: number): SafeHtml[] {
  const every = chart.categories.length > 6 ? 2 : 1;
  return chart.categories.map((name, index) =>
    index % every === 0
      ? html`<text
          class="axis"
          x="${LEFT + band * index + band / 2}"
          y="${HEIGHT - BOTTOM + 16}"
          text-anchor="middle"
          >${name}</text
        >`
      : html``,
  );
}

function stackedColumns(chart: Chart, top: number, band: number): SafeHtml[] {
  const barWidth = Math.min(48, band * 0.6);
  return chart.categories.flatMap((name, index) => {
    let floor = TOP + PLOT_HEIGHT;
    return chart.series.map((series, position) => {
      const value = series.values[index] ?? 0;
      const height = (value / top) * PLOT_HEIGHT;
      floor -= height;
      return value > 0
        ? html`<rect
            class="${SERIES_CLASS[position]}"
            x="${LEFT + band * index + (band - barWidth) / 2}"
            y="${floor}"
            width="${barWidth}"
            height="${height}"
            ><title>${name}, ${series.name}: ${tableText(chart.unit, value)}</title></rect
          >`
        : html``;
    });
  });
}

function goalLine(chart: Chart, top: number, band: number): SafeHtml {
  const points = (chart.goal ?? []).flatMap((goal, index) =>
    goal === null
      ? []
      : [
          {
            x: LEFT + band * index + band / 2,
            y: TOP + PLOT_HEIGHT - (goal / top) * PLOT_HEIGHT,
            goal,
            index,
          },
        ],
  );
  const path = points.map((point) => `${point.x},${point.y}`).join(' ');
  const marks = points.map(
    (point) =>
      html`<circle class="goal-dot" cx="${point.x}" cy="${point.y}" r="4"
        ><title>
          ${chart.categories[point.index]}, Goal: ${tableText(chart.unit, point.goal)}
        </title></circle
      >`,
  );
  return html`<polyline class="goal" points="${path}" />${marks}`;
}

function lineSeries(chart: Chart, top: number, band: number): SafeHtml[] {
  return chart.series.map((series, position) => {
    const points = series.values.map((value, index) => ({
      x: LEFT + band * index + band / 2,
      y: TOP + PLOT_HEIGHT - ((value ?? 0) / top) * PLOT_HEIGHT,
      value,
      index,
    }));
    const marks = points.map(
      (point) =>
        html`<circle class="dot ${SERIES_CLASS[position]}" cx="${point.x}" cy="${point.y}" r="4"
          ><title>
            ${chart.categories[point.index]}, ${series.name}: ${point.value ?? 0}
          </title></circle
        >`,
    );
    const path = points.map((point) => `${point.x},${point.y}`).join(' ');
    return html`<polyline class="line ${SERIES_CLASS[position]}" points="${path}" />${marks}`;
  });
}

function columnChart(chart: Chart): SafeHtml {
  const peak = maxOf(chart);
  // Counts stay whole numbers on the axis: a multiple of the tick count.
  const top =
    chart.unit === 'count' ? Math.max(TICKS, Math.ceil(peak / TICKS) * TICKS) : niceMax(peak);
  const band = PLOT_WIDTH / Math.max(1, chart.categories.length);
  const body =
    chart.kind === 'stacked'
      ? html`${stackedColumns(chart, top, band)}${chart.goal ? goalLine(chart, top, band) : html``}`
      : html`${lineSeries(chart, top, band)}`;
  return html`${gridLines(chart, top)}${body}${categoryLabels(chart, band)}`;
}

const ROW = 28;
const LABEL_WIDTH = 124;
const BAR_ROOM = WIDTH - LABEL_WIDTH - 64;

const LINE_CHARACTERS = 20;

/**
 * A bar label in at most two lines of about 20 characters, split between words; a longer label ends
 * in "…". The full name is in the label's tip and the bar's.
 */
export function labelLines(text: string): string[] {
  if (text.length <= LINE_CHARACTERS) {
    return [text];
  }
  const words = text.split(' ');
  let first = '';
  while (words.length > 0 && `${first} ${words[0]}`.trim().length <= LINE_CHARACTERS) {
    first = `${first} ${words.shift() ?? ''}`.trim();
  }
  const rest = words.join(' ');
  const second = rest.length > LINE_CHARACTERS ? `${rest.slice(0, LINE_CHARACTERS - 1)}…` : rest;
  return first ? [first, second] : [`${text.slice(0, LINE_CHARACTERS - 1)}…`];
}

function barLabel(name: string, y: number): SafeHtml {
  const lines = labelLines(name);
  const top = lines.length === 1 ? y + 17 : y + 11;
  const spans = lines.map(
    (line, index) => html`<tspan x="${LABEL_WIDTH - 6}" y="${top + index * 12}">${line}</tspan>`,
  );
  return html`<text class="axis" text-anchor="end"><title>${name}</title>${spans}</text>`;
}

/** The rows of a bar chart: a heading row where the group changes, then one row per bar. */
function barLayout(chart: Chart): { heading: string | null; index: number }[] {
  return chart.categories.flatMap((_name, index) => {
    const group = chart.groups?.[index] ?? null;
    const starts = group !== null && group !== (chart.groups?.[index - 1] ?? null);
    return starts
      ? [
          { heading: group, index },
          { heading: null, index },
        ]
      : [{ heading: null, index }];
  });
}

/** One horizontal bar per category, labelled with its value at the end, under its group's heading. */
function barRows(chart: Chart): { height: number; body: SafeHtml } {
  const values = chart.series[0]?.values ?? [];
  const top = Math.max(1, ...values.map((value) => value ?? 0));
  const layout = barLayout(chart);
  const rows = layout.map((slot, position) => {
    const y = TOP + ROW * position;
    if (slot.heading !== null) {
      return html`<text class="axis group" x="6" y="${y + 19}">${slot.heading}</text>`;
    }
    const name = chart.categories[slot.index] ?? '';
    const value = values[slot.index] ?? 0;
    const width = Math.max(value > 0 ? 2 : 0, (value / top) * BAR_ROOM);
    const full = chart.groups ? `${chart.groups[slot.index]}: ${name}` : name;
    return html`${barLabel(name, y)}
      <rect class="s1" x="${LABEL_WIDTH}" y="${y + 4}" width="${width}" height="18"
        ><title>${full}: ${tableText(chart.unit, value)}</title></rect
      >
      <text class="value" x="${LABEL_WIDTH + width + 6}" y="${y + 17}"
        >${axisText(chart.unit, value)}</text
      >`;
  });
  return { height: TOP * 2 + ROW * layout.length, body: html`${rows}` };
}

function legend(chart: Chart): SafeHtml | '' {
  const names = [
    ...chart.series.map((series, index) => ({ name: series.name, mark: SERIES_CLASS[index] })),
    ...(chart.goal ? [{ name: 'Goal', mark: 'goal-key' }] : []),
  ];
  if (chart.kind === 'bars' || names.length < 2) {
    return '';
  }
  return html`<ul class="chart-legend">
    ${names.map((item) => html`<li><span class="swatch ${item.mark}"></span>${item.name}</li>`)}
  </ul>`;
}

/** The same numbers as the chart, for anyone who cannot see it. */
function dataTable(chart: Chart): SafeHtml {
  const headers = [
    chart.categoryHeading,
    ...chart.series.map((series) => series.name),
    ...(chart.goal ? ['Goal'] : []),
  ];
  const rows = chart.categories.map((category, index) => {
    const name = chart.groups ? `${chart.groups[index]}: ${category}` : category;
    const cells = chart.series.map((series) => tableText(chart.unit, series.values[index] ?? 0));
    const goal = chart.goal ? [tableText(chart.unit, chart.goal[index] ?? null)] : [];
    return html`<tr>
      <td>${name}</td>
      ${[...cells, ...goal].map((cell) => html`<td>${cell}</td>`)}
    </tr>`;
  });
  const numeric = headers.map((_header, index) => index + 1).slice(1);
  return table(headers, rows, 'Nothing to show.', numeric);
}

/** A chart as accessible SVG (title, description, per-mark tips) above a table of its numbers. */
export function chartFigure(chart: Chart): SafeHtml {
  // The id comes from the title, so the same page is the same bytes on every request.
  const id = `chart-${chart.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const bars = chart.kind === 'bars';
  const drawn = bars ? barRows(chart) : { height: HEIGHT, body: columnChart(chart) };
  return html`<figure class="chart">
    <figcaption>${chart.title}</figcaption>
    ${chart.note ? html`<p class="sub chart-note">${chart.note}</p>` : ''} ${legend(chart)}
    <svg
      class="chart-svg"
      viewBox="0 0 ${WIDTH} ${drawn.height}"
      role="img"
      aria-labelledby="${id}-title ${id}-desc"
    >
      <title id="${id}-title">${chart.title}</title>
      <desc id="${id}-desc">${chart.description}</desc>
      ${drawn.body}
    </svg>
    <details class="chart-data">
      <summary>Show the numbers</summary>
      ${dataTable(chart)}
    </details>
  </figure>`;
}

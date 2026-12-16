/** What a chart shows: plain data, drawn as server-side SVG with a table of the same numbers. */
export type ChartUnit = 'dollars' | 'count';

export type ChartSeries = { name: string; values: Array<number | null> };

export type Chart = {
  /** `bars` is one horizontal bar per category; `stacked` is stacked columns with an optional goal line; `lines` is one line per series. */
  kind: 'bars' | 'stacked' | 'lines';
  title: string;
  description: string;
  /** Money is in cents; counts are counts. */
  unit: ChartUnit;
  /** Heading of the category column in the table. */
  categoryHeading: string;
  categories: string[];
  series: ChartSeries[];
  /** Bars only: the group each category sits under (a pipeline), drawn as a heading above its bars. */
  groups?: string[];
  /** One line under the chart's title, such as what was left out. */
  note?: string;
  /** A goal for each category (stacked only); null where none is set. */
  goal?: Array<number | null>;
};

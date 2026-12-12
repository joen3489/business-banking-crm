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
  /** A goal for each category (stacked only); null where none is set. */
  goal?: Array<number | null>;
};

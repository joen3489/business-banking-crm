/** Formats integer cents as dollars, e.g. 125050 becomes $1,250.50. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const dollars = Math.floor(absolute / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${dollars}.${String(absolute % 100).padStart(2, '0')}`;
}

/** Parses a dollar amount typed into a form to integer cents. Returns NaN when invalid. */
export function parseDollars(text: string): number {
  if (!/^\$?(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(text)) {
    return Number.NaN;
  }
  return Math.round(Number(text.replace(/[$,]/g, '')) * 100);
}

/** Formats basis points as a percent with two decimals, e.g. 650 becomes 6.50%. */
export function formatRate(basisPoints: number): string {
  return `${(basisPoints / 100).toFixed(2)}%`;
}

/**
 * Parses a percent typed into a form (at most 3 decimals) to basis points, rounding half up:
 * "6.5" is 650 and "6.125" is 613. Returns NaN when invalid or negative.
 */
export function parsePercent(text: string): number {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(text);
  if (!match) {
    return Number.NaN;
  }
  const fraction = (match[2] ?? '').padEnd(3, '0');
  const hundredths = Math.floor(Number(fraction) / 10) + (Number(fraction[2]) >= 5 ? 1 : 0);
  return Number(match[1]) * 100 + hundredths;
}

/** Dollars for management pages: 125050 becomes $1,251. Exports and record pages keep cents. */
export function formatWholeDollars(cents: number): string {
  const dollars = Math.round(Math.abs(cents) / 100);
  const text = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${cents < 0 && dollars > 0 ? '-' : ''}$${text}`;
}

/** Short dollars for a tile: $900, $450K, $9.5K, $1.2M. */
export function formatTileDollars(cents: number): string {
  const dollars = Math.round(Math.abs(cents) / 100);
  const sign = cents < 0 && dollars > 0 ? '-' : '';
  const short = (value: number, unit: string) =>
    `${sign}$${(Math.round(value * 10) / 10).toString()}${unit}`;
  if (dollars >= 999_500) {
    return short(dollars / 1_000_000, 'M');
  }
  if (dollars >= 10_000) {
    return `${sign}$${Math.round(dollars / 1000)}K`;
  }
  return dollars >= 1000 ? short(dollars / 1000, 'K') : `${sign}$${dollars}`;
}

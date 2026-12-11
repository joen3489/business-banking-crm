const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Cents as a short dollar figure for a sentence: $52.0M, $850K, $950. */
export function compactMoney(cents: number): string {
  const dollars = cents / 100;
  if (dollars >= 1_000_000_000) {
    return `$${(dollars / 1_000_000_000).toFixed(1)}B`;
  }
  if (dollars >= 1_000_000) {
    return `$${(dollars / 1_000_000).toFixed(1)}M`;
  }
  return dollars >= 1_000 ? `$${Math.round(dollars / 1_000)}K` : `$${Math.round(dollars)}`;
}

/** "Dec 11, 2026" from an ISO date or timestamp; anything else is returned as given. */
export function shortDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match ? `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}` : iso;
}

/** Whole days from one ISO date to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000);
}

/** "Apollo, Dec 11, 2026": where a figure came from and when. */
export function sourceLine(label: string, iso: string): string {
  return `${label}, ${shortDate(iso)}`;
}

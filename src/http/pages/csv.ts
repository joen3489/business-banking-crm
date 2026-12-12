import type { RouteResult } from '../router.ts';

/** One CSV cell: quoted per RFC 4180. Numbers are written as is; text that could run as a formula is defanged with `'`. */
export function csvCell(value: string | number | null): string {
  if (typeof value === 'number') {
    return String(value);
  }
  const text = value ?? '';
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A CSV download. The first row is the header. */
export function csvResult(
  filename: string,
  rows: Array<Array<string | number | null>>,
): RouteResult {
  return {
    status: 200,
    rowCount: Math.max(rows.length - 1, 0),
    type: 'text/csv; charset=utf-8',
    body: rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
    headers: {
      'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  };
}

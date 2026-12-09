/** Reads a quoted field that starts after its opening quote; returns the text and where the closing quote ends. */
function readQuoted(source: string, start: number): { value: string; next: number } {
  let value = '';
  let index = start;
  while (index < source.length) {
    const char = source.charAt(index);
    if (char === '"' && source.charAt(index + 1) === '"') {
      value += '"';
      index += 2;
    } else if (char === '"') {
      return { value, next: index + 1 };
    } else {
      value += char;
      index += 1;
    }
  }
  throw new Error('The file ends inside a quoted field');
}

const isNotBlank = (cells: string[]) => cells.length > 1 || cells[0] !== '';

/** A small RFC 4180 reader: quoted fields, doubled quotes, CRLF or LF, and a leading byte order mark. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let index = 0;
  const endField = () => {
    row.push(field);
    field = '';
  };
  while (index < source.length) {
    const char = source.charAt(index);
    index += 1;
    if (char === '"') {
      const quoted = readQuoted(source, index);
      field += quoted.value;
      index = quoted.next;
    } else if (char === ',') {
      endField();
    } else if (char === '\n') {
      endField();
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    endField();
    rows.push(row);
  }
  return rows.filter(isNotBlank);
}

export type CsvRow = { number: number; cells: Record<string, string> };

/** The first record is the header (row 1); data rows are numbered from 2, as a spreadsheet shows them. */
export function readTable(text: string): { headers: string[]; rows: CsvRow[] } {
  const [header, ...records] = parseCsv(text);
  const headers = (header ?? []).map((name) => name.trim());
  const rows = records.map((record, position) => ({
    number: position + 2,
    cells: Object.fromEntries(headers.map((name, column) => [name, (record[column] ?? '').trim()])),
  }));
  return { headers, rows };
}

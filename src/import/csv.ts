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

const isNotBlank = (record: CsvRecord) => record.cells.length > 1 || record.cells[0] !== '';

type CsvRecord = { cells: string[]; error?: string };

/**
 * A small RFC 4180 reader: CRLF or LF and a leading byte order mark. A quote opens a quoted field only
 * at the start of a field; elsewhere it is literal text. Text after a closing quote is a row error.
 */
const endsCleanly = (source: string, index: number) =>
  ['', ',', '\n'].includes(source.charAt(index));

function parseRecords(text: string): CsvRecord[] {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const records: CsvRecord[] = [];
  let row: string[] = [];
  let error: string | undefined;
  let field = '';
  let index = 0;
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRecord = () => {
    endField();
    records.push(error ? { cells: row, error } : { cells: row });
    row = [];
    error = undefined;
  };
  while (index < source.length) {
    const char = source.charAt(index);
    index += 1;
    if (char === '"' && field === '') {
      const quoted = readQuoted(source, index);
      field = quoted.value;
      index = quoted.next;
      error = endsCleanly(source, index) ? error : 'Text follows a closing quote';
    } else if (char === ',') {
      endField();
    } else if (char === '\n') {
      endRecord();
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    endRecord();
  }
  return records.filter(isNotBlank);
}

export function parseCsv(text: string): string[][] {
  return parseRecords(text).map((record) => record.cells);
}

export type CsvRow = { number: number; cells: Record<string, string>; error?: string };

/** One data row against the header: a count mismatch or malformed quoting is a row error. */
function toRow(headers: string[], record: CsvRecord, number: number): CsvRow {
  const cells = Object.fromEntries(
    headers.map((name, column) => [name, (record.cells[column] ?? '').trim()]),
  );
  const error =
    record.error ??
    (record.cells.length === headers.length
      ? undefined
      : `The row has ${record.cells.length} cells but the header has ${headers.length}`);
  return error ? { number, cells, error } : { number, cells };
}

/** The first record is the header (row 1); data rows are numbered from 2, as a spreadsheet shows them. */
export function readTable(text: string): { headers: string[]; rows: CsvRow[] } {
  const [header, ...records] = parseRecords(text);
  const headers = (header?.cells ?? []).map((name) => name.trim());
  const rows = records.map((record, position) => toRow(headers, record, position + 2));
  return { headers, rows };
}

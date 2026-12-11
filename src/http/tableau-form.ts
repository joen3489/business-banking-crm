type Columns = {
  source: string;
  label: string;
  kind: string;
  showCompany: boolean;
  showReports: boolean;
  isDeposits: boolean;
}[];

function columnsOf(form: URLSearchParams): Columns {
  const deposits = form.get('depositsColumn') ?? '';
  const count = Number(form.get('columnCount') ?? 0);
  const kept = Array.from({ length: count }, (_unused, index) => index).filter((index) =>
    form.has(`keep_${index}`),
  );
  return kept.map((index) => {
    const source = form.get(`source_${index}`) ?? '';
    return {
      source,
      label: (form.get(`label_${index}`) ?? '').trim() || source,
      kind: form.get(`kind_${index}`) ?? 'text',
      showCompany: form.has(`company_${index}`),
      showReports: form.has(`reports_${index}`),
      isDeposits: deposits !== '' && source === deposits,
    };
  });
}

/** One filter per line, "Field=Value"; lines without an equals sign are ignored. */
function filtersOf(form: URLSearchParams): { field: string; value: string }[] {
  return (form.get('filters') ?? '')
    .split('\n')
    .filter((line) => line.includes('='))
    .map((line) => {
      const at = line.indexOf('=');
      return { field: line.slice(0, at).trim(), value: line.slice(at + 1).trim() };
    });
}

/** Reads the feed form's repeating column rows and filter lines into the command's input. */
export function feedInput(form: URLSearchParams): Record<string, unknown> {
  const text = (name: string) => (form.get(name) ?? '').trim() || null;
  const linkColumn = text('linkColumn');
  return {
    name: form.get('name') ?? '',
    rmColumn: text('rmColumn'),
    role: form.get('role') === 'rm_source' ? 'rm_source' : 'info',
    isPrimary: form.has('isPrimary'),
    linkColumn,
    linkKind: linkColumn ? (form.get('linkKind') ?? null) : null,
    filters: filtersOf(form),
    syncDaily: form.has('syncDaily'),
    syncTime: form.get('syncTime') ?? '06:15',
    skipNonWorking: form.has('skipNonWorking'),
    columns: columnsOf(form),
  };
}

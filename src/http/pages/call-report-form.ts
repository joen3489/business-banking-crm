import type { DatabaseSync } from 'node:sqlite';
import { activeCallTemplates } from '../../commands/call-templates.ts';
import type { CallTemplateRow } from '../../commands/call-templates.ts';
import { CALL_TYPES } from '../../domain/call-types.ts';
import { currentPagePath } from '../form-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { selectField } from './widgets.ts';
import type { Option } from './widgets.ts';

/** Query names the template picker sets itself, so they are not carried over from the page. */
const OWN_PARAMS = ['template', 'add', 'saved', '_find', '_form', '_page'];

function pageUrl(): URL {
  return new URL(currentPagePath() ?? '/', 'http://local');
}

/** The active call report template the page was opened with (`?template=<id>`), if any. */
export function requestedTemplate(db: DatabaseSync): CallTemplateRow | undefined {
  const id = pageUrl().searchParams.get('template');
  return id ? activeCallTemplates(db).find((row) => row.id === id) : undefined;
}

/** The log form the page asked to open (`?add=log-call`); a template alone opens the call form. */
export function requestedLogForm(): string | null {
  const query = pageUrl().searchParams;
  return query.get('add') ?? (query.has('template') ? 'log-call' : null);
}

/**
 * "Use a call report template": a plain GET form that reloads this page with `?template=<id>`, so
 * the server draws the notes box with the template's headings. No script. The page's own query
 * (such as the deal an After the meeting sheet is for) is carried over.
 */
export function templatePicker(db: DatabaseSync, formId: string | null): SafeHtml {
  const templates = activeCallTemplates(db);
  if (templates.length === 0) {
    return html``;
  }
  const page = pageUrl();
  const keep = [...page.searchParams].filter(([name]) => !OWN_PARAMS.includes(name));
  const hidden = keep.map(
    ([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`,
  );
  const add = formId ? html`<input type="hidden" name="add" value="${formId}" />` : '';
  const options: Option[] = templates.map((row) => [row.id, row.name] as const);
  const chosen = page.searchParams.get('template') ?? '';
  return html`<form method="get" action="${page.pathname}" class="compose-tools template-picker">
    ${hidden}${add}
    ${selectField('Call report template', 'template', options, chosen, 'No template')}
    <button type="submit" class="small">Use template</button>
  </form>`;
}

const TYPE_OPTIONS: Option[] = CALL_TYPES.map(([key, label]) => [key, label] as const);

/** The call type picker; empty lets the server work it out from the company. */
export function callTypeField(value: string | null | undefined): SafeHtml {
  return selectField('Call type', 'callType', TYPE_OPTIONS, value ?? '', 'From the company');
}
